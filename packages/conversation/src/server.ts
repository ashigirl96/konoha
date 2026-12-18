import { fileURLToPath } from "node:url";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  type Bookmark,
  ConversationSettings,
  type ConversationView,
  isBookmarkCommand,
  RecordedEvent,
  type Utterance,
} from "./contract";
import {
  bookmarks,
  conversationSettings,
  conversations,
  liveConnections,
  sectionStarts,
  transcriptFragments,
} from "./schema";
import { assembleTranscript } from "./transcript-assembler";

export const migrationsFolder = fileURLToPath(
  new URL("../migrations/conversation", import.meta.url),
);

export type SecretStore = Pick<typeof Bun.secrets, "get" | "set">;
export type LiveSessionRequest = {
  apiKey: string;
  instructions: string;
  voice: ConversationSettings["voice"];
  offerSdp: string;
};
export type CreateLiveSession = (
  request: LiveSessionRequest,
) => Promise<{ sessionId: string; answerSdp: string }>;

const openAiKey = { service: "dev.kotoha.app", name: "openai-api-key" };

const instructionLines = {
  explanation: {
    japaneseOnRequest:
      "If the learner asks for an explanation in Japanese, answer briefly in Japanese, then continue in English.",
    englishOnly:
      "Always speak English. If the learner asks for an explanation, explain in simple English.",
  },
  speed: {
    slow: "Speak slowly, in clear and natural English, with short pauses between sentences.",
    slightlySlow: "Speak a little slower than usual, in clear and natural English.",
    natural: "Speak at a natural pace, in clear and natural English.",
  },
  correction: {
    onRequest:
      "Do not correct the learner's mistakes unless they explicitly ask you to correct them.",
    brief:
      "When the learner makes an important mistake, give one short hint and let them try again before giving the answer. Ignore small mistakes.",
  },
  responseWait: {
    long: "The learner needs time to think: after a hesitation or a short silence, wait instead of asking another question.",
    normal: "Reply once the learner has finished speaking.",
  },
} as const;

// GPT-Live has no speech-speed or turn-taking option, so those settings become instructions.
export function instructionsFor(settings: ConversationSettings) {
  return [
    "You are a friendly English conversation partner for a Japanese learner of English.",
    "Chat freely about whatever topic the learner brings up.",
    instructionLines.correction[settings.correction],
    instructionLines.speed[settings.speed],
    instructionLines.responseWait[settings.responseWait],
    instructionLines.explanation[settings.explanation],
    "If the learner says 「今の表現、覚えておきたい」, they are bookmarking what was just said: acknowledge it in a few words and carry on.",
    "Do not delegate to other agents or tools.",
    ...(settings.customInstructions.trim()
      ? [`The learner's own requests:\n${settings.customInstructions.trim()}`]
      : []),
  ].join("\n");
}

export const createOpenAiLiveSession: CreateLiveSession = async ({
  apiKey,
  instructions,
  voice,
  offerSdp,
}) => {
  const response = await fetch("https://api.openai.com/v1/live/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      session: {
        model: "gpt-live-1.1",
        instructions,
        audio: { output: { voice } },
        client: {
          data_channel: { allowed_client_events: ["session.close", "session.instructions.append"] },
        },
      },
      transport: { type: "webrtc", sdp: offerSdp },
    }),
  });
  if (!response.ok)
    throw new Error(`GPT-Live session failed: ${response.status} ${await response.text()}`);
  const body = (await response.json()) as { session: { id: string }; transport: { sdp: string } };
  return { sessionId: body.session.id, answerSdp: body.transport.sdp };
};

export class ConversationService {
  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly secrets: SecretStore = Bun.secrets,
    private readonly createLiveSession: CreateLiveSession = createOpenAiLiveSession,
    private readonly now: () => Date = () => new Date(),
    private readonly onSend: (studySessionId: string) => void = () => {},
  ) {}

  async hasApiKey() {
    return (await this.secrets.get(openAiKey)) !== null;
  }

  async setApiKey(value: string) {
    await this.secrets.set({ ...openAiKey, value: value.trim() });
  }

  getSettings(): ConversationSettings {
    const row = this.db.select().from(conversationSettings).get();
    return ConversationSettings.parse(row?.value ?? {});
  }

  saveSettings(input: unknown) {
    const value = ConversationSettings.parse(input);
    this.db
      .insert(conversationSettings)
      .values({ id: 1, value })
      .onConflictDoUpdate({ target: conversationSettings.id, set: { value } })
      .run();
  }

  async connect(studySessionId: string, offerSdp: string) {
    const apiKey = await this.secrets.get(openAiKey);
    if (!apiKey) throw new Error("OpenAI API key is not configured");
    // A study keeps the settings of its first connection, so changes apply from the next study.
    const settings = this.studySettings(studySessionId) ?? this.getSettings();
    this.onSend(studySessionId);
    const live = await this.createLiveSession({
      apiKey,
      instructions: instructionsFor(settings),
      voice: settings.voice,
      offerSdp,
    });
    const connectionId = crypto.randomUUID();
    const at = this.now().toISOString();
    this.db.transaction((tx) => {
      tx.insert(conversations)
        .values({ id: crypto.randomUUID(), studySessionId, createdAt: at, settings })
        .onConflictDoNothing()
        .run();
      const conversation = tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.studySessionId, studySessionId))
        .get()!;
      tx.insert(liveConnections)
        .values({
          id: connectionId,
          conversationId: conversation.id,
          liveSessionId: live.sessionId,
          connectedAt: at,
        })
        .run();
    });
    return { connectionId, answerSdp: live.answerSdp };
  }

  // Idempotent per (connection, event_id): the WebView resends a batch until this returns.
  record(connectionId: string, events: unknown[]) {
    const parsed = RecordedEvent.array().parse(events);
    this.db.transaction((tx) => {
      for (const e of parsed) {
        if (e.type === "session.closed") {
          tx.update(liveConnections)
            .set({ closedConfirmedAt: this.now().toISOString() })
            .where(eq(liveConnections.id, connectionId))
            .run();
          continue;
        }
        if (e.type === "bookmark.shortcut") {
          tx.insert(bookmarks)
            .values({
              id: `${connectionId}/${e.id}`,
              connectionId,
              eventId: e.event_id,
              method: "shortcut",
              createdAt: this.now().toISOString(),
            })
            .onConflictDoNothing()
            .run();
          continue;
        }
        if (e.type === "section.started") {
          tx.insert(sectionStarts)
            .values({ connectionId, eventId: e.event_id, section: e.section, startMs: e.start_ms })
            .onConflictDoNothing()
            .run();
          continue;
        }
        tx.insert(transcriptFragments)
          .values({
            connectionId,
            eventId: e.event_id,
            type: e.type,
            delta: e.delta,
            startMs: e.start_ms,
            endMs: e.end_ms,
          })
          .onConflictDoNothing()
          .run();
      }
    });
    if (parsed.some((e) => e.type === "session.input_transcript.delta"))
      this.markSpokenBookmarks(connectionId);
  }

  // Keyed by the command, so a mark the learner has taken off is not put back by the next record.
  private markSpokenBookmarks(connectionId: string) {
    const connection = this.connection(connectionId);
    if (!connection) return;
    const { utterances } = this.assemble(connection);
    utterances.forEach((command, i) => {
      if (!isBookmarkCommand(command)) return;
      const target = utterances.slice(0, i).findLast((u) => !isBookmarkCommand(u));
      if (!target) return;
      this.db
        .insert(bookmarks)
        .values({
          id: `${connectionId}/voice/${command.fragmentEventIds[0]}`,
          connectionId,
          eventId: target.fragmentEventIds.at(-1)!,
          method: "voice",
          createdAt: this.now().toISOString(),
        })
        .onConflictDoNothing()
        .run();
    });
  }

  // Called once the WebView has flushed every event of a call, whether it hung up or the call dropped.
  end(connectionId: string) {
    this.db
      .update(liveConnections)
      .set({ endedAt: this.now().toISOString() })
      .where(and(eq(liveConnections.id, connectionId), isNull(liveConnections.endedAt)))
      .run();
  }

  private studySettings(studySessionId: string) {
    const conversation = this.db
      .select({ settings: conversations.settings })
      .from(conversations)
      .where(eq(conversations.studySessionId, studySessionId))
      .get();
    return conversation && ConversationSettings.parse(conversation.settings ?? {});
  }

  // Stars or unstars an utterance; unstarring removes every way it was marked.
  setBookmark(utteranceId: string, on: boolean) {
    const connectionId = utteranceId.slice(0, utteranceId.indexOf("/"));
    const connection = this.connection(connectionId);
    const utterance =
      connection && this.assemble(connection).utterances.find((u) => u.id === utteranceId);
    if (!utterance) throw new Error(`Unknown utterance: ${utteranceId}`);
    const at = this.now().toISOString();
    if (on) {
      this.db
        .insert(bookmarks)
        .values({
          id: crypto.randomUUID(),
          connectionId,
          eventId: utterance.fragmentEventIds[0]!,
          method: "star",
          createdAt: at,
        })
        .run();
      return;
    }
    this.db
      .update(bookmarks)
      .set({ removedAt: at })
      .where(
        and(
          eq(bookmarks.connectionId, connectionId),
          inArray(bookmarks.eventId, utterance.fragmentEventIds),
          isNull(bookmarks.removedAt),
        ),
      )
      .run();
  }

  // Runs inside the caller's transaction: the transcript, bookmarks and connections all go.
  delete(tx: BunSQLiteDatabase, studySessionId: string) {
    const conversation = tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.studySessionId, studySessionId))
      .get();
    if (!conversation) return;
    const connectionIds = tx
      .select({ id: liveConnections.id })
      .from(liveConnections)
      .where(eq(liveConnections.conversationId, conversation.id))
      .all()
      .map((c) => c.id);
    tx.delete(bookmarks).where(inArray(bookmarks.connectionId, connectionIds)).run();
    tx.delete(transcriptFragments)
      .where(inArray(transcriptFragments.connectionId, connectionIds))
      .run();
    tx.delete(liveConnections).where(eq(liveConnections.conversationId, conversation.id)).run();
    tx.delete(conversations).where(eq(conversations.id, conversation.id)).run();
  }

  private connection(id: string) {
    return this.db.select().from(liveConnections).where(eq(liveConnections.id, id)).get();
  }

  private assemble(c: typeof liveConnections.$inferSelect) {
    const fragments = this.db
      .select()
      .from(transcriptFragments)
      .where(eq(transcriptFragments.connectionId, c.id))
      .orderBy(asc(transcriptFragments.seq))
      .all();
    return assembleTranscript(c.id, [
      ...fragments.map((f) => ({
        type: f.type,
        event_id: f.eventId,
        delta: f.delta,
        start_ms: f.startMs,
        end_ms: f.endMs,
      })),
      ...(c.closedConfirmedAt ? [{ type: "session.closed" }] : []),
      ...(c.endedAt ? [{ type: "connection.ended" }] : []),
    ]);
  }

  get(studySessionId: string): ConversationView | undefined {
    const conversation = this.db
      .select({ id: conversations.id, settings: conversations.settings })
      .from(conversations)
      .where(eq(conversations.studySessionId, studySessionId))
      .get();
    if (!conversation) return undefined;
    const connections = this.db
      .select()
      .from(liveConnections)
      .where(eq(liveConnections.conversationId, conversation.id))
      .orderBy(asc(liveConnections.connectedAt), sql`rowid`)
      .all();
    const view: ConversationView = {
      id: conversation.id,
      settings: ConversationSettings.parse(conversation.settings ?? {}),
      connections: [],
      utterances: [],
      bookmarks: [],
    };
    for (const c of connections) {
      const { utterances, gapPossible } = this.assemble(c);
      const marks = this.db
        .select()
        .from(bookmarks)
        .where(and(eq(bookmarks.connectionId, c.id), isNull(bookmarks.removedAt)))
        .orderBy(asc(bookmarks.createdAt), sql`rowid`)
        .all();
      const state = gapPossible ? "gapPossible" : c.endedAt ? "closed" : "live";
      const starts = this.db
        .select()
        .from(sectionStarts)
        .where(eq(sectionStarts.connectionId, c.id))
        .orderBy(asc(sectionStarts.startMs))
        .all();
      view.connections.push({ id: c.id, connectedAt: c.connectedAt, state });
      view.utterances.push(
        ...utterances.map((u) => ({
          ...u,
          section: starts.findLast((s) => s.startMs <= u.startMs)?.section ?? ("chat" as const),
        })),
      );
      view.bookmarks.push(...mergeBookmarks(utterances, marks));
    }
    return view;
  }
}

// Each mark lands on the utterance now holding its fragment; one whose fragment has not been saved yet waits.
function mergeBookmarks(
  utterances: Utterance[],
  marks: (typeof bookmarks.$inferSelect)[],
): Bookmark[] {
  const holder = new Map(utterances.flatMap((u) => u.fragmentEventIds.map((e) => [e, u.id])));
  const merged = new Map<string, Bookmark>();
  for (const { id, eventId, method, createdAt } of marks) {
    const utteranceId = holder.get(eventId);
    if (!utteranceId) continue;
    const bookmark = merged.get(utteranceId);
    if (!bookmark) merged.set(utteranceId, { id, utteranceId, methods: [method], createdAt });
    else if (!bookmark.methods.includes(method)) bookmark.methods.push(method);
  }
  return utterances.flatMap((u) => merged.get(u.id) ?? []);
}

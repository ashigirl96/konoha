import { fileURLToPath } from "node:url";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import { ConversationSettings, type ConversationView, RecordedEvent } from "./contract";
import {
  conversationSettings,
  conversations,
  liveConnections,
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
        client: { data_channel: { allowed_client_events: ["session.close"] } },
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
    };
    for (const c of connections) {
      const fragments = this.db
        .select()
        .from(transcriptFragments)
        .where(eq(transcriptFragments.connectionId, c.id))
        .orderBy(asc(transcriptFragments.seq))
        .all();
      const { utterances, gapPossible } = assembleTranscript(c.id, [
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
      const state = gapPossible ? "gapPossible" : c.endedAt ? "closed" : "live";
      view.connections.push({ id: c.id, connectedAt: c.connectedAt, state });
      view.utterances.push(...utterances);
    }
    return view;
  }
}

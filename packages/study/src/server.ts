import { fileURLToPath } from "node:url";

import {
  type AnalysisInput,
  AnalysisResult,
  type LearningAnalyzer,
  type LearningLookup,
  type Source,
} from "@kotoha/analysis/contract";
import { isBookmarkCommand } from "@kotoha/conversation/contract";
import type { ConversationService } from "@kotoha/conversation/server";
import type { KnowledgeSource } from "@kotoha/knowledge/contract";
import type { KnowledgeService } from "@kotoha/knowledge/server";
import type { SelfAssessment } from "@kotoha/learner/contract";
import type { LearnerService } from "@kotoha/learner/server";
import type { DailyNote } from "@kotoha/note/contract";
import type { NoteService } from "@kotoha/note/server";
import { and, desc, eq, getTableColumns, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import type {
  AnalysisRun,
  DeletionImpact,
  DeletionScope,
  DeletionTarget,
  ExternalSend,
  StudyHistoryEntry,
  StudySession,
} from "./contract";
import { analysisRuns, externalSends, studySessions } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/study", import.meta.url));

export class StudyService {
  private queue = Promise.resolve();

  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly note: NoteService,
    private readonly knowledge: KnowledgeService,
    private readonly learner: LearnerService,
    private readonly conversation: ConversationService,
    private readonly analyzer: LearningAnalyzer,
    private readonly now: () => Date = () => new Date(),
  ) {
    // The queue that would have finished these died with the previous process.
    db.update(analysisRuns)
      .set({ status: "interrupted" })
      .where(inArray(analysisRuns.status, ["pending", "running"]))
      .run();
  }

  start(): StudySession {
    const at = this.now();
    const session = {
      id: crypto.randomUUID(),
      date: localDate(at),
      startedAt: at.toISOString(),
      endedAt: null,
    };
    this.db.insert(studySessions).values(session).run();
    return session;
  }

  // The note page follows the session's date, so crossing midnight mid-study keeps the same page.
  openNote(sessionId: string): DailyNote {
    return this.note.get(this.session(sessionId).date);
  }

  saveNote(sessionId: string, text: string): DailyNote {
    return this.note.save(this.session(sessionId).date, text);
  }

  // Each session with its latest Analysis Run, so its status survives leaving the screen.
  getHistory(): StudyHistoryEntry[] {
    const { input: _, ...runColumns } = getTableColumns(analysisRuns);
    const latestRuns = new Map(
      this.db
        .select(runColumns)
        .from(analysisRuns)
        .orderBy(sql`${analysisRuns}.rowid`)
        .all()
        .map((run) => [run.sessionId, run]),
    );
    return this.db
      .select()
      .from(studySessions)
      .orderBy(desc(studySessions.startedAt))
      .all()
      .map((session) => ({ ...session, analysisRun: latestRuns.get(session.id) ?? null }));
  }

  // Fixes the note blocks and utterances added or changed since earlier runs of the day, then
  // analyzes them in the background. Returns null when there is nothing new to analyze.
  finish(sessionId: string): AnalysisRun | null {
    const { date } = this.session(sessionId);
    this.db
      .update(studySessions)
      .set({ endedAt: this.now().toISOString() })
      .where(eq(studySessions.id, sessionId))
      .run();
    const note = this.note.get(date);
    const conversation = this.conversation.get(sessionId);
    const utterances = (conversation?.utterances ?? [])
      .filter((u) => !isBookmarkCommand(u))
      .map(({ id, speaker, text, possiblyIncomplete }) => ({
        id,
        speaker,
        text,
        possiblyIncomplete,
      }));
    const sessionRuns = this.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.sessionId, sessionId))
      .orderBy(desc(sql`${analysisRuns}.rowid`))
      .all();
    const latest = sessionRuns[0];
    const tried = new Set(sessionRuns.flatMap(({ input }) => utterancesOf(input).map(inputKey)));
    if (latest?.noteVersion === note.version && utterances.every((u) => tried.has(inputKey(u))))
      return toRun(latest);

    const covered = this.coveredInputs(date);
    const isNew = (b: { id: string; text: string }) =>
      b.text.trim() !== "" && !covered.has(inputKey(b));
    const fresh = utterances.filter(isNew);
    const given = new Set(fresh.map((u) => u.id));
    const input = {
      date,
      noteBlocks: note.blocks.filter(isNew),
      utterances: fresh,
      bookmarks: (conversation?.bookmarks ?? [])
        .filter((b) => given.has(b.utteranceId))
        .map(({ id, utteranceId }) => ({ id, utteranceId })),
    };
    if (input.noteBlocks.length === 0 && input.utterances.length === 0) return null;

    return this.enqueue(sessionId, note.version, input);
  }

  // Analyzes a failed or interrupted run's saved input again under a new run ID, leaving out
  // blocks and utterances a later finish or retry has already taken over.
  retry(runId: string): AnalysisRun {
    const run = this.runRow(runId);
    if (run.status !== "failed" && run.status !== "interrupted") return toRun(run);
    const covered = this.coveredInputs(run.input.date);
    const isNew = (b: { id: string; text: string }) => !covered.has(inputKey(b));
    const utterances = utterancesOf(run.input).filter(isNew);
    const kept = new Set(utterances.map((u) => u.id));
    const input = {
      ...run.input,
      noteBlocks: run.input.noteBlocks.filter(isNew),
      utterances,
      // Runs saved before bookmarks existed have none.
      bookmarks: (run.input.bookmarks ?? []).filter((b) => kept.has(b.utteranceId)),
    };
    if (input.noteBlocks.length === 0 && input.utterances.length === 0) {
      const first = [...run.input.noteBlocks, ...utterancesOf(run.input)][0];
      // Everything it held has been deleted.
      if (!first) return toRun(run);
      return toRun(covered.get(inputKey(first))!);
    }
    return this.enqueue(run.sessionId, run.noteVersion, input);
  }

  // What delete would remove, worked out by deleting inside a transaction that is rolled back.
  deletionImpact(target: DeletionTarget, scope: DeletionScope = noExtras): DeletionImpact {
    const dryRun = new Error("dry run");
    let impact: DeletionImpact | undefined;
    try {
      this.db.transaction((tx) => {
        impact = this.remove(tx, target, scope);
        throw dryRun;
      });
    } catch (e) {
      if (e !== dryRun) throw e;
    }
    return impact!;
  }

  delete(target: DeletionTarget, scope: DeletionScope = noExtras): DeletionImpact {
    return this.db.transaction((tx) => this.remove(tx, target, scope));
  }

  private remove(
    tx: BunSQLiteDatabase,
    target: DeletionTarget,
    scope: DeletionScope,
  ): DeletionImpact {
    const runs = tx.select().from(analysisRuns).all();
    const extraBlocks = new Set(scope.noteBlocks.map((b) => b.blockId));
    const sessionGone = (sessionId: string) =>
      target.type === "conversation" && sessionId === target.sessionId;
    const blockGone = (date: string, blockId: string) =>
      (target.type === "note" && date === target.date) || extraBlocks.has(blockId);
    const gone = (s: KnowledgeSource) =>
      "utteranceId" in s ? sessionGone(s.sessionId) : blockGone(s.date, s.blockId);

    const deletedTexts =
      target.type === "conversation"
        ? [
            ...(this.conversation.get(target.sessionId)?.utterances ?? []),
            ...runs.filter((r) => sessionGone(r.sessionId)).flatMap((r) => utterancesOf(r.input)),
          ]
        : [
            ...this.note.get(target.date).blocks,
            ...runs.flatMap((r) => r.input.noteBlocks.filter((b) => blockGone(r.input.date, b.id))),
          ];
    const texts = new Set(deletedTexts.map((t) => normalize(t.text)).filter((t) => t !== ""));
    const same = (text: string) => texts.has(normalize(text));
    const sameText = {
      items: this.knowledge.withSameText(same),
      noteBlocks: this.note
        .blocksWithSameText(same)
        .filter((b) => target.type !== "note" || b.date !== target.date),
    };

    this.knowledge.delete(tx, scope.itemIds);
    const items = this.knowledge.forgetSources(tx, gone);
    const history = this.learner.forgetSources(tx, gone);
    // The saved analysis input is the last copy; retries and running analyses read it back.
    for (const run of runs) {
      const said = !sessionGone(run.sessionId);
      const input = {
        ...run.input,
        noteBlocks: run.input.noteBlocks.filter((b) => !blockGone(run.input.date, b.id)),
        utterances: said ? utterancesOf(run.input) : [],
        bookmarks: said ? (run.input.bookmarks ?? []) : [],
      };
      tx.update(analysisRuns).set({ input }).where(eq(analysisRuns.id, run.id)).run();
    }
    if (target.type === "conversation") this.conversation.delete(tx, target.sessionId);
    else this.note.removeBlocks(tx, target.date);
    for (const [date, blocks] of Map.groupBy(scope.noteBlocks, (b) => b.date))
      this.note.removeBlocks(tx, date, new Set(blocks.map((b) => b.blockId)));

    return {
      sources: items.sources + history.sources,
      items: items.items,
      observations: history.observations,
      excludedObservations: history.excluded,
      sameText,
    };
  }

  // Called right before the data leaves, so a send that then fails is still on the record.
  recordLiveSession(studySessionId: string) {
    const { date } = this.session(studySessionId);
    this.recordSend("openai", { kind: "liveSession", studySessionId, date });
  }

  private recordSend(destination: ExternalSend["destination"], scope: ExternalSend["scope"]) {
    this.db
      .insert(externalSends)
      .values({ id: crypto.randomUUID(), sentAt: this.now().toISOString(), destination, scope })
      .run();
  }

  // Newest first.
  sends(): ExternalSend[] {
    return this.db
      .select()
      .from(externalSends)
      .orderBy(desc(sql`rowid`))
      .all();
  }

  deleteSends(ids: string[]) {
    this.db.delete(externalSends).where(inArray(externalSends.id, ids)).run();
  }

  // A self-assessment from reviewing a library item, kept for each usage the item practices.
  review(itemId: string, rating: SelfAssessment): void {
    const item = this.knowledge.get(itemId);
    if (!item) throw new Error(`Unknown Knowledge Item: ${itemId}`);
    this.learner.assess(
      itemId,
      item.usages.map((u) => u.id),
      rating,
    );
  }

  getAnalysisRun(id: string): AnalysisRun {
    return toRun(this.runRow(id));
  }

  // Resolves once every queued analysis has been saved or has failed.
  idle(): Promise<void> {
    return this.queue;
  }

  // The latest live run on the date that analyzes each note block and utterance, keyed by ID and text.
  private coveredInputs(date: string) {
    const runs = this.db
      .select(getTableColumns(analysisRuns))
      .from(analysisRuns)
      .innerJoin(studySessions, eq(analysisRuns.sessionId, studySessions.id))
      .where(
        and(
          eq(studySessions.date, date),
          notInArray(analysisRuns.status, ["failed", "interrupted"]),
        ),
      )
      .orderBy(sql`${analysisRuns}.rowid`)
      .all();
    return new Map(
      runs.flatMap((run) =>
        [...run.input.noteBlocks, ...utterancesOf(run.input)].map((b) => [inputKey(b), run]),
      ),
    );
  }

  private enqueue(sessionId: string, noteVersion: number, input: AnalysisInput): AnalysisRun {
    const row = {
      id: crypto.randomUUID(),
      sessionId,
      noteVersion,
      input,
      status: "pending" as const,
      summary: null,
      error: null,
    };
    this.db.insert(analysisRuns).values(row).run();
    this.queue = this.queue.then(() => this.analyze(row.id, sessionId, row.input));
    return toRun(row);
  }

  private async analyze(runId: string, sessionId: string, input: AnalysisInput): Promise<void> {
    // Moves the run on only from the expected status, so a run another process has since marked
    // interrupted (and retried) can never land its result.
    const advance = (
      from: AnalysisRun["status"],
      values: Partial<typeof analysisRuns.$inferInsert>,
      db = this.db,
    ) =>
      db
        .update(analysisRuns)
        .set(values)
        .where(and(eq(analysisRuns.id, runId), eq(analysisRuns.status, from)))
        .returning({ id: analysisRuns.id })
        .all().length === 1;
    if (!advance("pending", { status: "running" })) return;
    try {
      this.recordSend("anthropic", {
        kind: "analysis",
        studySessionId: sessionId,
        date: input.date,
        noteBlocks: input.noteBlocks.length,
        utterances: input.utterances.length,
        bookmarks: input.bookmarks.length,
      });
      const result = AnalysisResult.parse(
        await this.analyzer.analyze(input, this.lookupFor(input.date)),
      );
      const cutOff = new Set(input.utterances.filter((u) => u.possiblyIncomplete).map((u) => u.id));
      // An utterance cut off by a dropped call is unfinished, not wrong.
      const findings = result.knowledge.map((finding) =>
        finding.sources.every((s) => s.type === "utterance" && cutOff.has(s.utteranceId))
          ? { ...finding, correction: undefined }
          : finding,
      );
      this.db.transaction((tx) => {
        // Read back inside the transaction: whatever was deleted meanwhile is gone from it.
        const left = this.runRow(runId, tx).input;
        const kept = new Set([...left.noteBlocks, ...utterancesOf(left)].map((b) => b.id));
        const cite = (sources: Source[]) =>
          sources
            .map((s) => toKnowledgeSource(sessionId, input, s))
            .filter((s) => kept.has("blockId" in s ? s.blockId : s.utteranceId));
        const usageIds = this.knowledge.recordUsages(tx, result.usages);
        const usageOf = (key: string) => {
          const i = result.usages.findIndex((u) => u.key === key);
          if (i < 0) throw new Error(`Analysis referred to a usage it did not define: ${key}`);
          return usageIds[i]!;
        };
        const filed = findings
          .map(({ usageKeys, ...finding }) => ({
            ...finding,
            usageIds: usageKeys.map(usageOf),
            sources: cite(finding.sources),
          }))
          .filter((f) => f.sources.length > 0);
        const { created, reappeared } = this.knowledge.record(tx, filed);
        const { hintRetries, noEnglish } = this.learner.record(
          tx,
          result.observations.map(({ usageKey, intent, scene, sources, ...o }) => {
            const cited = withBookmarks(input, cite(sources));
            // Kept without evidence rather than dropped, so later retries still point at it.
            const evidenced = cited.length > 0;
            return {
              ...o,
              date: input.date,
              sessionId,
              usageId: usageKey === undefined ? null : usageOf(usageKey),
              section: sectionOf(input, sources),
              intent: evidenced ? (intent ?? null) : null,
              scene: evidenced ? (scene ?? null) : null,
              sources: cited,
            };
          }),
        );
        const corrections = filed.filter((f) => f.correction).length;
        const saved = advance(
          "running",
          {
            status: "succeeded",
            summary: {
              hintRetries,
              noEnglish,
              newItems: created,
              reappearedItems: reappeared,
              corrections,
            },
          },
          tx,
        );
        if (!saved) throw new Error(`Analysis Run ${runId} is no longer running`);
      });
    } catch (e) {
      advance("running", { status: "failed", error: e instanceof Error ? e.message : String(e) });
    }
  }

  private runRow(id: string, db = this.db) {
    const row = db.select().from(analysisRuns).where(eq(analysisRuns.id, id)).get();
    if (!row) throw new Error(`Unknown Analysis Run: ${id}`);
    return row;
  }

  // Past learning as the analyzer may see it: only days before the analyzed one, within a window.
  private lookupFor(date: string): LearningLookup {
    const since = new Date(Date.parse(date) - lookbackDays * 86_400_000).toISOString().slice(0, 10);
    return {
      searchKnowledge: (query) => this.knowledge.search({ query }),
      getKnowledge: (id) => this.knowledge.get(id),
      getLearningHistory: (usageId) => this.learner.history(usageId),
      getRecentMistakes: () => this.learner.recentMistakes({ since, until: date }),
      getPreviousSessions: () =>
        this.db
          .selectDistinct({ date: studySessions.date })
          .from(studySessions)
          .where(and(lt(studySessions.date, date), gte(studySessions.date, since)))
          .orderBy(desc(studySessions.date))
          .all()
          .map(({ date }) => ({
            date,
            notes: this.note
              .get(date)
              .blocks.filter((b) => b.text.trim() !== "")
              .slice(0, excerpt.blocks)
              .map((b) => b.text.slice(0, excerpt.chars)),
          })),
    };
  }

  private session(id: string): StudySession {
    const session = this.db.select().from(studySessions).where(eq(studySessions.id, id)).get();
    if (!session) throw new Error(`Unknown Study Session: ${id}`);
    return session;
  }
}

const lookbackDays = 30;
const noExtras: DeletionScope = { itemIds: [], noteBlocks: [] };
const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
const excerpt = { blocks: 5, chars: 200 };

const inputKey = (b: { id: string; text: string }) => JSON.stringify([b.id, b.text]);
// Runs saved before conversations were analyzed have no utterances.
const utterancesOf = (input: AnalysisInput) => input.utterances ?? [];

// Conversation lines without a section are chat; an event backed only by notes has none.
function sectionOf(input: AnalysisInput, sources: Source[]) {
  const said = sources.flatMap((s) =>
    s.type === "utterance" ? input.utterances.filter((u) => u.id === s.utteranceId) : [],
  );
  if (said.length === 0) return null;
  return said.some((u) => u.section === "practice") ? "practice" : "chat";
}

// A bookmark on a cited utterance is one more piece of evidence for the same event.
function withBookmarks(input: AnalysisInput, sources: KnowledgeSource[]): KnowledgeSource[] {
  return sources.flatMap((s): KnowledgeSource[] =>
    "utteranceId" in s
      ? [
          s,
          ...input.bookmarks
            .filter((b) => b.utteranceId === s.utteranceId)
            .map((b) => ({ ...s, bookmarkId: b.id })),
        ]
      : [s],
  );
}

// The analyzer may only cite what it was given; anything else would lead nowhere.
function toKnowledgeSource(
  sessionId: string,
  input: AnalysisInput,
  source: Source,
): KnowledgeSource {
  if (source.type === "utterance") {
    const u = input.utterances.find((u) => u.id === source.utteranceId);
    if (!u) throw new Error(`Analysis cited an utterance it was not given: ${source.utteranceId}`);
    return { date: input.date, sessionId, utteranceId: u.id, excerpt: u.text };
  }
  const block = input.noteBlocks.find((b) => b.id === source.blockId);
  if (!block) throw new Error(`Analysis cited a note block it was not given: ${source.blockId}`);
  return { date: input.date, blockId: block.id, excerpt: block.text };
}

function toRun(row: Omit<typeof analysisRuns.$inferSelect, "input">): AnalysisRun {
  const { id, sessionId, noteVersion, status, summary, error } = row;
  return { id, sessionId, noteVersion, status, summary, error };
}

function localDate(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

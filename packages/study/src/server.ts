import { fileURLToPath } from "node:url";

import {
  type AnalysisInput,
  AnalysisResult,
  type LearningAnalyzer,
  type LearningLookup,
  type Source,
} from "@kotoha/analysis/contract";
import type { ConversationService } from "@kotoha/conversation/server";
import type { KnowledgeSource } from "@kotoha/knowledge/contract";
import type { KnowledgeService } from "@kotoha/knowledge/server";
import type { DailyNote } from "@kotoha/note/contract";
import type { NoteService } from "@kotoha/note/server";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import type { AnalysisRun, StudySession } from "./contract";
import { analysisRuns, studySessions } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/study", import.meta.url));

export class StudyService {
  private queue = Promise.resolve();
  private readonly lookup: LearningLookup;

  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly note: NoteService,
    private readonly knowledge: KnowledgeService,
    private readonly conversation: ConversationService,
    private readonly analyzer: LearningAnalyzer,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.lookup = {
      searchKnowledge: (query) => knowledge.search({ query }),
      getKnowledge: (id) => knowledge.get(id),
    };
  }

  start(): StudySession {
    const at = this.now();
    const session = { id: crypto.randomUUID(), date: localDate(at), startedAt: at.toISOString() };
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

  getHistory(): StudySession[] {
    return this.db.select().from(studySessions).orderBy(desc(studySessions.startedAt)).all();
  }

  // Fixes the note blocks and utterances added or changed since earlier runs of the day, then
  // analyzes them in the background. Returns null when there is nothing new to analyze.
  finish(sessionId: string): AnalysisRun | null {
    const { date } = this.session(sessionId);
    const note = this.note.get(date);
    const utterances = (this.conversation.get(sessionId)?.utterances ?? []).map(
      ({ id, speaker, text, possiblyIncomplete }) => ({ id, speaker, text, possiblyIncomplete }),
    );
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

    const seen = new Set(
      this.db
        .select({ input: analysisRuns.input })
        .from(analysisRuns)
        .innerJoin(studySessions, eq(analysisRuns.sessionId, studySessions.id))
        .where(and(eq(studySessions.date, date), ne(analysisRuns.status, "failed")))
        .all()
        .flatMap(({ input }) => [...input.noteBlocks, ...utterancesOf(input)].map(inputKey)),
    );
    const isNew = (b: { id: string; text: string }) =>
      b.text.trim() !== "" && !seen.has(inputKey(b));
    const input = {
      date,
      noteBlocks: note.blocks.filter(isNew),
      utterances: utterances.filter(isNew),
    };
    if (input.noteBlocks.length === 0 && input.utterances.length === 0) return null;

    const row = {
      id: crypto.randomUUID(),
      sessionId,
      noteVersion: note.version,
      input,
      status: "pending" as const,
      summary: null,
      error: null,
    };
    this.db.insert(analysisRuns).values(row).run();
    this.queue = this.queue.then(() => this.analyze(row.id, sessionId, input));
    return toRun(row);
  }

  getAnalysisRun(id: string): AnalysisRun {
    const row = this.db.select().from(analysisRuns).where(eq(analysisRuns.id, id)).get();
    if (!row) throw new Error(`Unknown Analysis Run: ${id}`);
    return toRun(row);
  }

  // Resolves once every queued analysis has been saved or has failed.
  idle(): Promise<void> {
    return this.queue;
  }

  private async analyze(runId: string, sessionId: string, input: AnalysisInput): Promise<void> {
    const setRun = (values: Partial<typeof analysisRuns.$inferInsert>, db = this.db) =>
      db.update(analysisRuns).set(values).where(eq(analysisRuns.id, runId)).run();
    try {
      setRun({ status: "running" });
      const result = AnalysisResult.parse(await this.analyzer.analyze(input, this.lookup));
      const cutOff = new Set(input.utterances.filter((u) => u.possiblyIncomplete).map((u) => u.id));
      // An utterance cut off by a dropped call is unfinished, not wrong.
      const findings = result.knowledge.map((finding) =>
        finding.sources.every((s) => s.type === "utterance" && cutOff.has(s.utteranceId))
          ? { ...finding, correction: undefined }
          : finding,
      );
      this.db.transaction((tx) => {
        const { created, reappeared } = this.knowledge.record(
          tx,
          findings.map((finding) => ({
            ...finding,
            sources: finding.sources.map((s) => toKnowledgeSource(sessionId, input, s)),
          })),
        );
        const corrections = findings.filter((f) => f.correction).length;
        setRun(
          {
            status: "succeeded",
            summary: { newItems: created, reappearedItems: reappeared, corrections },
          },
          tx,
        );
      });
    } catch (e) {
      setRun({ status: "failed", error: e instanceof Error ? e.message : String(e) });
    }
  }

  private session(id: string): StudySession {
    const session = this.db.select().from(studySessions).where(eq(studySessions.id, id)).get();
    if (!session) throw new Error(`Unknown Study Session: ${id}`);
    return session;
  }
}

const inputKey = (b: { id: string; text: string }) => JSON.stringify([b.id, b.text]);
// Runs saved before conversations were analyzed have no utterances.
const utterancesOf = (input: AnalysisInput) => input.utterances ?? [];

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

function toRun(row: typeof analysisRuns.$inferSelect): AnalysisRun {
  const { id, sessionId, noteVersion, status, summary, error } = row;
  return { id, sessionId, noteVersion, status, summary, error };
}

function localDate(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

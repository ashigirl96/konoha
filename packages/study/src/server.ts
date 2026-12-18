import { fileURLToPath } from "node:url";

import {
  type AnalysisInput,
  AnalysisResult,
  type LearningAnalyzer,
  type LearningLookup,
  type Source,
} from "@kotoha/analysis/contract";
import type { KnowledgeSource } from "@kotoha/knowledge/contract";
import type { KnowledgeService } from "@kotoha/knowledge/server";
import type { DailyNote } from "@kotoha/note/contract";
import type { NoteService } from "@kotoha/note/server";
import { and, desc, eq, gte, lt, ne, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import type { AnalysisRun, StudySession } from "./contract";
import { analysisRuns, studySessions } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/study", import.meta.url));

export class StudyService {
  private queue = Promise.resolve();

  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly note: NoteService,
    private readonly knowledge: KnowledgeService,
    private readonly analyzer: LearningAnalyzer,
    private readonly now: () => Date = () => new Date(),
  ) {}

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

  // Fixes the note blocks added or changed since earlier runs of the day, then analyzes them in
  // the background. Returns null when there is nothing new to analyze.
  finish(sessionId: string): AnalysisRun | null {
    const { date } = this.session(sessionId);
    const note = this.note.get(date);
    const latest = this.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.sessionId, sessionId))
      .orderBy(desc(sql`${analysisRuns}.rowid`))
      .get();
    if (latest?.noteVersion === note.version) return toRun(latest);

    const seen = new Set(
      this.db
        .select({ input: analysisRuns.input })
        .from(analysisRuns)
        .innerJoin(studySessions, eq(analysisRuns.sessionId, studySessions.id))
        .where(and(eq(studySessions.date, date), ne(analysisRuns.status, "failed")))
        .all()
        .flatMap(({ input }) => input.noteBlocks.map(blockKey)),
    );
    const noteBlocks = note.blocks.filter((b) => b.text.trim() !== "" && !seen.has(blockKey(b)));
    if (noteBlocks.length === 0) return null;

    const row = {
      id: crypto.randomUUID(),
      sessionId,
      noteVersion: note.version,
      input: { date, noteBlocks },
      status: "pending" as const,
      summary: null,
      error: null,
    };
    this.db.insert(analysisRuns).values(row).run();
    this.queue = this.queue.then(() => this.analyze(row.id, row.input));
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

  private async analyze(runId: string, input: AnalysisInput): Promise<void> {
    const setRun = (values: Partial<typeof analysisRuns.$inferInsert>, db = this.db) =>
      db.update(analysisRuns).set(values).where(eq(analysisRuns.id, runId)).run();
    try {
      setRun({ status: "running" });
      const result = AnalysisResult.parse(
        await this.analyzer.analyze(input, this.lookupFor(input.date)),
      );
      this.db.transaction((tx) => {
        const { created, reappeared } = this.knowledge.record(
          tx,
          result.knowledge.map((finding) => ({
            ...finding,
            sources: finding.sources.map((s) => toKnowledgeSource(input, s)),
          })),
        );
        const corrections = result.knowledge.filter((f) => f.correction).length;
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

  // Past learning as the analyzer may see it: only days before the analyzed one, within a window.
  private lookupFor(date: string): LearningLookup {
    const since = new Date(Date.parse(date) - lookbackDays * 86_400_000).toISOString().slice(0, 10);
    return {
      searchKnowledge: (query) => this.knowledge.search({ query }),
      getKnowledge: (id) => this.knowledge.get(id),
      getLearningHistory: () => [],
      getRecentMistakes: () => [],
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
const excerpt = { blocks: 5, chars: 200 };

const blockKey = (b: { id: string; text: string }) => JSON.stringify([b.id, b.text]);

// The analyzer may only cite blocks it was given; anything else would lead nowhere.
function toKnowledgeSource(input: AnalysisInput, source: Source): KnowledgeSource {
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

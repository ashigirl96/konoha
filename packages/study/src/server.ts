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
import {
  and,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lt,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  type AnalysisRun,
  type PracticePlan,
  type PracticePlanState,
  PracticePlanText,
  type PracticeTheme,
  type StudyHistoryEntry,
  type StudySession,
} from "./contract";
import { analysisRuns, practicePlans, studySessions } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/study", import.meta.url));

export type WritePracticePlan = (themes: PracticeTheme[]) => PracticePlanText;

const sceneChars = 60;
const patternChars = 50;

// A fixed Japanese template in the spirit of SPEC chapter 4; one question per scene, one short hint.
export const templatePracticePlan: WritePracticePlan = (themes) => ({
  chat: "まず英語で自由に話してください。練習のテーマや狙いの表現は、私が練習に移るまで先に伝えないでください。日本語の説明は頼んだときだけ短くお願いします。",
  practice:
    themes.length === 0
      ? null
      : [
          "練習に移ったら、次の場面を一つずつ出して、私がどう言うかを一問ずつ聞いてください。",
          ...themes.map(
            (t, i) =>
              `${i + 1}. ${(t.scene ?? `「${t.meaning}」を伝えたい`).slice(0, sceneChars)}場面（狙い: ${t.pattern.slice(0, patternChars)}）`,
          ),
          "質問に狙いの表現を入れないでください。私が話し終えてから、誤りがあれば短いヒントを一度だけください。答えを求められたら、すぐにお手本を言ってください。",
        ].join("\n"),
});

export class StudyService {
  private queue = Promise.resolve();
  // Lost on restart; the previous plan, or the fixed one, stays usable either way.
  private planError: string | null = null;

  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly note: NoteService,
    private readonly knowledge: KnowledgeService,
    private readonly learner: LearnerService,
    private readonly conversation: ConversationService,
    private readonly analyzer: LearningAnalyzer,
    private readonly now: () => Date = () => new Date(),
    private readonly writePlan: WritePracticePlan = templatePracticePlan,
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
      practicePlanId: null,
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
      .map(({ id, speaker, text, possiblyIncomplete, section }) => ({
        id,
        speaker,
        text,
        possiblyIncomplete,
        ...(section === "practice" && { section }),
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
      const first = [...run.input.noteBlocks, ...utterancesOf(run.input)][0]!;
      return toRun(covered.get(inputKey(first))!);
    }
    return this.enqueue(run.sessionId, run.noteVersion, input);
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

  getPracticePlan(): PracticePlanState {
    const { generated, edit } = this.latestPlans();
    const proposal = edit && generated && generated.id !== edit.basedOn ? generated : null;
    return {
      current: toPlan(edit ?? generated) ?? {
        ...templatePracticePlan([]),
        id: null,
        createdAt: null,
        themes: [],
        edited: false,
      },
      proposal: toPlan(proposal),
      error: this.planError,
    };
  }

  // Chooses the themes again from the learner's state, keeping out what the learner took out.
  generatePracticePlan(): PracticePlan {
    return this.writeNewPlan(this.latestPlans().generated?.excluded ?? []);
  }

  excludeFromPracticePlan(usageId: string): PracticePlan {
    return this.writeNewPlan([...(this.latestPlans().generated?.excluded ?? []), usageId]);
  }

  // Saved as the learner's own version, which later generated plans never overwrite.
  editPracticePlan(text: PracticePlanText): PracticePlan {
    const { chat, practice } = PracticePlanText.parse(text);
    const { generated, edit } = this.latestPlans();
    const row = {
      id: crypto.randomUUID(),
      createdAt: this.now().toISOString(),
      edited: true,
      basedOn: edit ? edit.basedOn : (generated?.id ?? null),
      themes: (edit ?? generated)?.themes ?? [],
      excluded: [],
      chat,
      practice: practice?.trim() ? practice : null,
    };
    this.db.insert(practicePlans).values(row).run();
    return toPlan(row)!;
  }

  // Gives up the learner's edit for the newest generated plan.
  discardPracticePlanEdit(): void {
    this.db
      .update(practicePlans)
      .set({ discardedAt: this.now().toISOString() })
      .where(and(eq(practicePlans.edited, true), isNull(practicePlans.discardedAt)))
      .run();
  }

  // What GPT-Live gets on 練習に移る; null when the plan has nothing to practice.
  startPractice(sessionId: string): string | null {
    this.session(sessionId);
    const { current } = this.getPracticePlan();
    if (current.practice === null) return null;
    this.db
      .update(studySessions)
      .set({ practicePlanId: current.id })
      .where(eq(studySessions.id, sessionId))
      .run();
    return current.practice;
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
      const cite = (sources: Source[]) =>
        sources.map((s) => toKnowledgeSource(sessionId, input, s));
      this.db.transaction((tx) => {
        const usageIds = this.knowledge.recordUsages(tx, result.usages);
        const usageOf = (key: string) => {
          const i = result.usages.findIndex((u) => u.key === key);
          if (i < 0) throw new Error(`Analysis referred to a usage it did not define: ${key}`);
          return usageIds[i]!;
        };
        const { created, reappeared } = this.knowledge.record(
          tx,
          findings.map(({ usageKeys, ...finding }) => ({
            ...finding,
            usageIds: usageKeys.map(usageOf),
            sources: cite(finding.sources),
          })),
        );
        const { hintRetries, noEnglish } = this.learner.record(
          tx,
          result.observations.map(({ usageKey, intent, scene, sources, ...o }) => ({
            ...o,
            date: input.date,
            sessionId,
            usageId: usageKey === undefined ? null : usageOf(usageKey),
            section: sectionOf(input, sources),
            intent: intent ?? null,
            scene: scene ?? null,
            sources: withBookmarks(input, cite(sources)),
          })),
        );
        const corrections = findings.filter((f) => f.correction).length;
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
      return;
    }
    // New results start a fresh plan; what the learner took out last time may come back.
    try {
      this.writeNewPlan([]);
    } catch (e) {
      this.planError = e instanceof Error ? e.message : String(e);
    }
  }

  private writeNewPlan(excluded: string[]): PracticePlan {
    const candidates = this.learner.planCandidates(excluded);
    const usages = new Map(
      this.knowledge.usages(candidates.map((c) => c.usageId)).map((u) => [u.id, u]),
    );
    const themes = candidates.flatMap(({ usageId, ...why }) => {
      const usage = usages.get(usageId);
      return usage ? [{ usageId, pattern: usage.pattern, meaning: usage.meaning, ...why }] : [];
    });
    const row = {
      id: crypto.randomUUID(),
      createdAt: this.now().toISOString(),
      edited: false,
      basedOn: null,
      themes,
      excluded,
      ...PracticePlanText.parse(this.writePlan(themes)),
    };
    this.db.insert(practicePlans).values(row).run();
    this.planError = null;
    return toPlan(row)!;
  }

  private latestPlans() {
    const latest = (where: SQL | undefined) =>
      this.db
        .select()
        .from(practicePlans)
        .where(where)
        .orderBy(desc(sql`${practicePlans}.rowid`))
        .get();
    return {
      generated: latest(eq(practicePlans.edited, false)),
      edit: latest(and(eq(practicePlans.edited, true), isNull(practicePlans.discardedAt))),
    };
  }

  private runRow(id: string) {
    const row = this.db.select().from(analysisRuns).where(eq(analysisRuns.id, id)).get();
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

function toPlan(row: typeof practicePlans.$inferInsert | undefined | null): PracticePlan | null {
  if (!row) return null;
  const { id, createdAt, themes, chat, practice = null, edited } = row;
  return { id, createdAt, themes, chat, practice, edited };
}

function toRun(row: Omit<typeof analysisRuns.$inferSelect, "input">): AnalysisRun {
  const { id, sessionId, noteVersion, status, summary, error } = row;
  return { id, sessionId, noteVersion, status, summary, error };
}

function localDate(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

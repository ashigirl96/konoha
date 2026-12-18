import { fileURLToPath } from "node:url";

import {
  type AnalysisInput,
  AnalysisResult,
  type LearningAnalyzer,
  type LearningLookup,
  type Source,
} from "@kotoha/analysis/contract";
import { type ConversationView, isBookmarkCommand } from "@kotoha/conversation/contract";
import type { ConversationService } from "@kotoha/conversation/server";
import type { Correction, KnowledgeSource } from "@kotoha/knowledge/contract";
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
  type DeletionImpact,
  type DeletionScope,
  type DeletionTarget,
  type ExternalSend,
  type HeldFragment,
  type PracticePlan,
  type PracticePlanState,
  PracticePlanText,
  type PracticeTheme,
  type SplitOutcome,
  type StudyHistoryEntry,
  type StudySession,
  type UsageParts,
  UsageSplit,
} from "./contract";
import {
  analysisRuns,
  externalSends,
  heldFragments,
  practicePlans,
  studySessions,
  usageMerges,
  usageSplits,
} from "./schema";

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
    const { input: _, reanalyzes: __, ...runColumns } = getTableColumns(analysisRuns);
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
      .map((session) => ({
        ...session,
        analysisRun: latestRuns.get(session.id) ?? null,
        held: this.heldOf(session.id),
      }));
  }

  // What the session's runs left unsettled, oldest first.
  private heldOf(sessionId: string): HeldFragment[] {
    return this.db
      .select({
        id: heldFragments.id,
        reason: heldFragments.reason,
        excerpt: heldFragments.excerpt,
        sources: heldFragments.sources,
      })
      .from(heldFragments)
      .innerJoin(analysisRuns, eq(heldFragments.runId, analysisRuns.id))
      .where(and(eq(analysisRuns.sessionId, sessionId), isNull(heldFragments.settledByRunId)))
      .orderBy(sql`${heldFragments}.rowid`)
      .all();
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
    const utterances = analyzable(conversation);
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
    const input = {
      date,
      noteBlocks: note.blocks.filter(isNew),
      utterances: fresh,
      bookmarks: bookmarksOn(conversation, fresh),
    };
    if (input.noteBlocks.length === 0 && input.utterances.length === 0) return null;

    return this.enqueue(sessionId, note.version, input);
  }

  // Analyzes the session's held fragments again as they read now, together with whatever was
  // added since; null when nothing is held.
  reanalyzeHeld(sessionId: string): AnalysisRun | null {
    const held = this.heldOf(sessionId);
    if (held.length === 0) return null;
    const { date } = this.session(sessionId);
    const cited = new Set(held.flatMap((h) => h.sources.map(sourceId)));
    const covered = this.coveredInputs(date);
    const wanted = (b: { id: string; text: string }) =>
      b.text.trim() !== "" && (cited.has(b.id) || !covered.has(inputKey(b)));
    const note = this.note.get(date);
    const conversation = this.conversation.get(sessionId);
    const utterances = analyzable(conversation).filter(wanted);
    const input = {
      date,
      noteBlocks: note.blocks.filter(wanted),
      utterances,
      bookmarks: bookmarksOn(conversation, utterances),
    };
    return this.enqueue(
      sessionId,
      note.version,
      input,
      held.map((h) => h.id),
    );
  }

  // Analyzes a failed or interrupted run's saved input again under a new run ID, leaving out
  // blocks and utterances a later finish or retry has already taken over.
  retry(runId: string): AnalysisRun {
    const run = this.runRow(runId);
    if (run.status !== "failed" && run.status !== "interrupted") return toRun(run);
    const covered = this.coveredInputs(run.input.date);
    const reanalyzes = run.reanalyzes ?? [];
    const stillHeld = new Set(
      this.heldOf(run.sessionId)
        .filter((h) => reanalyzes.includes(h.id))
        .flatMap((h) => h.sources.map(sourceId)),
    );
    const isNew = (b: { id: string; text: string }) =>
      stillHeld.has(b.id) || !covered.has(inputKey(b));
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
    return this.enqueue(run.sessionId, run.noteVersion, input, reanalyzes);
  }

  // Stars or unstars a line; once it has been analyzed, the exchange around it is reviewed again so
  // its evidence follows the star. Returns that review, or null when the line awaits analysis anyway.
  setBookmark(utteranceId: string, on: boolean): AnalysisRun | null {
    this.conversation.setBookmark(utteranceId, on);
    const run = this.db
      .select({ sessionId: analysisRuns.sessionId, input: analysisRuns.input })
      .from(analysisRuns)
      .where(notInArray(analysisRuns.status, ["failed", "interrupted"]))
      .all()
      .find(({ input }) => utterancesOf(input).some((u) => u.id === utteranceId));
    if (!run) return null;
    const conversation = this.conversation.get(run.sessionId);
    const lines = analyzable(conversation);
    const at = lines.findIndex((u) => u.id === utteranceId);
    // shortcut: a fixed window of the turns around the line, widen it if reviews misjudge the help given.
    const utterances = lines.slice(Math.max(0, at - 3), at + 2);
    return this.enqueue(run.sessionId, this.note.get(run.input.date).version, {
      date: run.input.date,
      noteBlocks: [],
      utterances,
      bookmarks: bookmarksOn(conversation, utterances),
    });
  }

  // Takes back a correction together with the stumbles it stood for.
  retractCorrection(itemId: string, correction: Correction) {
    this.db.transaction((tx) => {
      const { usageIds, sources } = this.knowledge.retractCorrection(tx, itemId, correction);
      this.learner.retractMistakes(tx, usageIds, new Set(sources.map(sourceId)));
    });
    this.refreshPlan();
  }

  usageParts(usageId: string): UsageParts {
    const merges = this.db
      .select()
      .from(usageMerges)
      .where(eq(usageMerges.intoUsageId, usageId))
      .orderBy(sql`rowid`)
      .all();
    const usages = new Map(
      this.knowledge.usages(merges.map((m) => m.fromUsageId)).map((u) => [u.id, u]),
    );
    return {
      items: this.knowledge.linkedTo(usageId),
      observations: this.learner.history(usageId),
      merges: merges.map((m) => ({ id: m.id, usage: usages.get(m.fromUsageId)! })),
    };
  }

  // Gives the merged usage back what it had, and keeps analysis from merging the two again.
  unmergeUsage(mergeId: string): void {
    this.db.transaction((tx) => {
      const merge = tx.select().from(usageMerges).where(eq(usageMerges.id, mergeId)).get();
      if (!merge) throw new Error(`Unknown usage merge: ${mergeId}`);
      const { fromUsageId: from, intoUsageId: into } = merge;
      this.knowledge.unmoveItems(tx, from, into, merge.items);
      this.learner.unmergeUsage(tx, from, into, merge.history);
      tx.delete(usageMerges).where(eq(usageMerges.id, mergeId)).run();
      tx.insert(usageSplits)
        .values({ fromUsageId: into, intoUsageId: from })
        .onConflictDoNothing()
        .run();
    });
  }

  // Moves the chosen items and history to a new usage; history tied to both is held rather than
  // counted twice, and analysis never merges the two again.
  splitUsage(from: string, input: unknown): SplitOutcome {
    const { pattern, meaning, itemIds, observationIds } = UsageSplit.parse(input);
    if (this.knowledge.usages([from]).length === 0) throw new Error(`Unknown Usage: ${from}`);
    return this.db.transaction((tx) => {
      const [into] = this.knowledge.recordUsages(tx, [{ pattern, meaning }]) as [string];
      const moved = this.knowledge.moveItems(tx, from, into, itemIds).itemIds;
      const movedPlaces = new Set(
        this.knowledge
          .linkedTo(into)
          .flatMap((i) => i.sources)
          .map(sourceId),
      );
      const stayed = new Set(this.knowledge.linkedTo(from).map((i) => i.id));
      const held = this.learner.splitUsage(tx, from, into, {
        observationIds,
        tiedToBoth: (o) => o.sources.some((s) => movedPlaces.has(sourceId(s))),
        usageOfReview: (itemId) =>
          moved.includes(itemId) ? into : stayed.has(itemId) ? from : null,
      });
      tx.insert(usageSplits).values({ fromUsageId: from, intoUsageId: into }).run();
      return { usage: { id: into, pattern, meaning }, ...held };
    });
  }

  // Runs inside the caller's transaction; usages the learner pulled apart are left as they are.
  private mergeUsages(
    tx: BunSQLiteDatabase,
    found: { existingUsageId?: string; mergeUsageIds?: string[] }[],
  ): Map<string, string> {
    const apart = this.apart(tx);
    const merged = new Map<string, string>();
    for (const { existingUsageId: into, mergeUsageIds = [] } of found)
      for (const from of mergeUsageIds) {
        if (!into || from === into || merged.has(from) || apart(from, into)) continue;
        if (this.knowledge.usages([from, into]).length < 2)
          throw new Error(`Analysis merged a usage that does not exist: ${from} into ${into}`);
        tx.insert(usageMerges)
          .values({
            id: crypto.randomUUID(),
            fromUsageId: from,
            intoUsageId: into,
            items: this.knowledge.moveItems(tx, from, into),
            history: this.learner.mergeUsage(tx, from, into),
            mergedAt: this.now().toISOString(),
          })
          .run();
        merged.set(from, into);
      }
    return merged;
  }

  private apart(tx: BunSQLiteDatabase): (a: string, b: string) => boolean {
    const pairs = new Set(
      tx
        .select()
        .from(usageSplits)
        .all()
        .flatMap((p) => [`${p.fromUsageId} ${p.intoUsageId}`, `${p.intoUsageId} ${p.fromUsageId}`]),
    );
    return (a, b) => pairs.has(`${a} ${b}`);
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
    const impact = this.db.transaction((tx) => this.remove(tx, target, scope));
    this.refreshPlan();
    return impact;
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
    // A held fragment quotes its sources, so it goes with any of them.
    const heldGone = tx
      .select()
      .from(heldFragments)
      .all()
      .filter((h) => h.sources.some(gone))
      .map((h) => h.id);
    if (heldGone.length > 0)
      tx.delete(heldFragments).where(inArray(heldFragments.id, heldGone)).run();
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
    this.refreshPlan();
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

  private enqueue(
    sessionId: string,
    noteVersion: number,
    input: AnalysisInput,
    reanalyzes: string[] = [],
  ): AnalysisRun {
    const row = {
      id: crypto.randomUUID(),
      sessionId,
      noteVersion,
      input,
      status: "pending" as const,
      summary: null,
      error: null,
      reanalyzes,
    };
    this.db.insert(analysisRuns).values(row).run();
    this.queue = this.queue.then(() => this.analyze(row.id, sessionId, row.input, reanalyzes));
    return toRun(row);
  }

  private async analyze(
    runId: string,
    sessionId: string,
    input: AnalysisInput,
    reanalyzes: string[],
  ): Promise<void> {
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
      const onlyCutOff = (sources: Source[]) =>
        sources.every((s) => s.type === "utterance" && cutOff.has(s.utteranceId));
      const findings = result.knowledge.map((finding) =>
        onlyCutOff(finding.sources) ? { ...finding, correction: undefined } : finding,
      );
      const unfinished = result.observations.filter(
        (o) => o.outcome === "mistaken" && onlyCutOff(o.sources),
      );
      const observations = withoutObservations(result.observations, unfinished);
      this.db.transaction((tx) => {
        // Read back inside the transaction: whatever was deleted meanwhile is gone from it.
        const left = this.runRow(runId, tx).input;
        const kept = new Set([...left.noteBlocks, ...utterancesOf(left)].map((b) => b.id));
        const cite = (sources: Source[]) =>
          sources
            .map((s) => toKnowledgeSource(sessionId, input, s))
            .filter((s) => kept.has("blockId" in s ? s.blockId : s.utteranceId));
        const merged = this.mergeUsages(tx, result.usages);
        const usageIds = this.knowledge.recordUsages(
          tx,
          result.usages.map((u) => ({
            ...u,
            existingUsageId:
              u.existingUsageId && (merged.get(u.existingUsageId) ?? u.existingUsageId),
          })),
        );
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
        const apart = this.apart(tx);
        const { created, reappeared } = this.knowledge.record(tx, filed, apart);
        const { hintRetries, noEnglish } = this.learner.record(
          tx,
          observations.map(({ usageKey, intent, scene, sources, ...o }) => {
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
          new Set([...input.noteBlocks, ...input.utterances].map((b) => b.id)),
          apart,
        );
        if (reanalyzes.length > 0)
          tx.update(heldFragments)
            .set({ settledByRunId: runId })
            .where(and(inArray(heldFragments.id, reanalyzes), isNull(heldFragments.settledByRunId)))
            .run();
        const held = [
          ...(result.held ?? []),
          ...unfinished.map((o) => ({ reason: "incomplete", excerpt: "", sources: o.sources })),
        ].flatMap(({ sources, ...h }) => {
          const cited = cite(sources);
          if (cited.length === 0) return [];
          const excerpt = h.excerpt || cited.map((s) => s.excerpt).join(" / ");
          return [{ ...h, excerpt, id: crypto.randomUUID(), runId, sources: cited }];
        });
        if (held.length > 0) tx.insert(heldFragments).values(held).run();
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
      return;
    }
    // New results start a fresh plan; what the learner took out last time may come back.
    this.refreshPlan([]);
  }

  // Follows a change in the learner's state; a learner's edit keeps it as a proposal beside it.
  // A failure leaves the learning saved and the previous plan in use.
  private refreshPlan(excluded = this.latestPlans().generated?.excluded ?? []) {
    try {
      this.writeNewPlan(excluded);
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

// Bookmark commands are how the learner starred a line, not something they said to learn from.
function analyzable(conversation: ConversationView | undefined): AnalysisInput["utterances"] {
  return (conversation?.utterances ?? [])
    .filter((u) => !isBookmarkCommand(u))
    .map(({ id, speaker, text, possiblyIncomplete, section }) => ({
      id,
      speaker,
      text,
      possiblyIncomplete,
      ...(section === "practice" && { section }),
    }));
}

function bookmarksOn(
  conversation: ConversationView | undefined,
  utterances: { id: string }[],
): AnalysisInput["bookmarks"] {
  const given = new Set(utterances.map((u) => u.id));
  return (conversation?.bookmarks ?? [])
    .filter((b) => given.has(b.utteranceId))
    .map(({ id, utteranceId }) => ({ id, utteranceId }));
}

const sourceId = (s: KnowledgeSource) => ("blockId" in s ? s.blockId : s.utteranceId);

// Drops some observations, pointing retries of a dropped one at nothing.
function withoutObservations<T extends { retryOf?: number }>(all: T[], dropped: T[]): T[] {
  if (dropped.length === 0) return all;
  const kept = all.filter((o) => !dropped.includes(o));
  return kept.map((o) => {
    if (o.retryOf === undefined) return o;
    const i = kept.indexOf(all[o.retryOf]!);
    return { ...o, retryOf: i < 0 ? undefined : i };
  });
}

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

import { fileURLToPath } from "node:url";

import type { KnowledgeSource } from "@kotoha/knowledge/contract";
import { type SQL, and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  type LabeledObservation,
  type LearnerState,
  type LearningObservation,
  type NewObservation,
  type PlanCandidate,
  type SelfAssessment,
  type UsageMove,
  type UsageStatus,
  isMastered,
  isStumble,
  labelOf,
  practiceLimit,
  proficiencyOf,
  stateOf,
} from "./contract";
import { learningObservations, selfAssessments, usageStatuses } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/learner", import.meta.url));

// An observation whose evidence was all deleted keeps its row, so retries of it keep their label.
const counted = sql`json_array_length(${learningObservations.sources}) > 0`;

export class LearnerService {
  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // Runs inside the caller's transaction so observations land together with the rest of the analysis.
  // The places analyzed are judged anew: an earlier observation of the same usage and outcome at one
  // of them is updated in place (staying retracted if it was), and the rest lose those places. One the
  // learner moved to a usage pulled apart from the one found keeps the learner's usage.
  record(
    tx: BunSQLiteDatabase,
    found: NewObservation[],
    analyzed: ReadonlySet<string>,
    apart: (a: string, b: string) => boolean = () => false,
  ): { hintRetries: number; noEnglish: number } {
    const earlier = tx
      .select()
      .from(learningObservations)
      .all()
      .filter((o) => o.sources.some((s) => analyzed.has(placeOf(s))));
    const matched = found.map(({ usageId, outcome, sources }) => {
      const places = new Set(sources.map(placeOf));
      const i = earlier.findIndex(
        (o) =>
          (o.usageId === usageId ||
            (o.usageId !== null && usageId !== null && apart(o.usageId, usageId))) &&
          o.outcome === outcome &&
          o.sources.some((s) => places.has(placeOf(s))),
      );
      return i < 0 ? undefined : earlier.splice(i, 1)[0];
    });
    const ids = found.map((_, i) => matched[i]?.id ?? crypto.randomUUID());
    const rows = found.map(({ retryOf, ...o }, i) => {
      if (retryOf !== undefined && retryOf >= i)
        throw new Error(`Observation ${i} retries one that does not come before it: ${retryOf}`);
      const before = matched[i];
      return {
        ...o,
        usageId: before ? before.usageId : o.usageId,
        id: ids[i]!,
        retryOfId: retryOf === undefined ? null : ids[retryOf]!,
        // Evidence from places not analyzed this time stays.
        sources: [
          ...(before?.sources.filter((s) => !analyzed.has(placeOf(s))) ?? []),
          ...o.sources,
        ],
        retractedAt: before?.retractedAt ?? null,
      };
    });
    for (const o of earlier) {
      const rest = o.sources.filter((s) => !analyzed.has(placeOf(s)));
      if (rest.length > 0) {
        tx.update(learningObservations)
          .set({ sources: rest })
          .where(eq(learningObservations.id, o.id))
          .run();
        continue;
      }
      tx.update(learningObservations)
        .set({ retryOfId: null })
        .where(eq(learningObservations.retryOfId, o.id))
        .run();
      tx.delete(learningObservations).where(eq(learningObservations.id, o.id)).run();
    }
    for (const row of rows)
      tx.insert(learningObservations)
        .values(row)
        .onConflictDoUpdate({ target: learningObservations.id, set: row })
        .run();
    this.refill(tx);
    const live = rows.filter((o) => o.retractedAt === null);
    return {
      hintRetries: live.filter((o) => labelOf(o) === "ヒントで言い直せた").length,
      noEnglish: live.filter((o) => o.outcome === "noEnglish").length,
    };
  }

  // Takes a judgment back, so it counts nowhere and analyzing the same place again won't restore it.
  retract(id: string): void {
    this.db.transaction((tx) => {
      this.markRetracted(tx, [id]);
      this.refill(tx);
    });
  }

  // Runs inside the caller's transaction: takes back the stumbles on these usages that rest on any
  // of these places.
  retractMistakes(tx: BunSQLiteDatabase, usageIds: string[], places: ReadonlySet<string>): void {
    const mistakes = this.live(
      and(
        inArray(learningObservations.usageId, usageIds),
        eq(learningObservations.outcome, "mistaken"),
      ),
      tx,
    ).all();
    this.markRetracted(
      tx,
      mistakes.filter((o) => o.sources.some((s) => places.has(placeOf(s)))).map((o) => o.id),
    );
    this.refill(tx);
  }

  private markRetracted(tx: BunSQLiteDatabase, ids: string[]) {
    tx.update(learningObservations)
      .set({ retractedAt: this.now().toISOString() })
      .where(inArray(learningObservations.id, ids))
      .run();
  }

  // Runs inside the caller's transaction; an observation left with no evidence stops counting.
  forgetSources(
    tx: BunSQLiteDatabase,
    gone: (s: KnowledgeSource) => boolean,
  ): { sources: number; observations: number; excluded: number } {
    const result = { sources: 0, observations: 0, excluded: 0 };
    for (const o of tx.select().from(learningObservations).all()) {
      const kept = o.sources.filter((s) => !gone(s));
      if (kept.length === o.sources.length) continue;
      result.sources += o.sources.length - kept.length;
      result.observations++;
      if (kept.length === 0) result.excluded++;
      tx.update(learningObservations)
        .set(kept.length > 0 ? { sources: kept } : { sources: [], intent: null, scene: null })
        .where(eq(learningObservations.id, o.id))
        .run();
    }
    if (result.excluded > 0) this.refill(tx);
    return result;
  }

  history(usageId: string): LabeledObservation[] {
    return this.live(eq(learningObservations.usageId, usageId))
      .orderBy(learningObservations.date, sql`rowid`)
      .all()
      .map((o) => ({ ...o, label: labelOf(o) }));
  }

  state(usageId: string): LearnerState {
    return (
      this.standings(this.db).find((s) => s.state.usageId === usageId) ??
      standing(usageId, [], undefined, undefined)
    ).state;
  }

  // Every usage that is practicing, waiting for a slot or mastered.
  board(): ({ usageId: string } & LearnerState)[] {
    return this.standings(this.db)
      .map((s) => s.state)
      .filter((s) => s.status !== null);
  }

  // Only an answered review is assessed; it ranks practice candidates but never counts as use.
  assess(itemId: string, usageIds: string[], rating: SelfAssessment): void {
    this.db.transaction((tx) => {
      tx.insert(selfAssessments)
        .values({ id: crypto.randomUUID(), itemId, usageIds, rating, at: this.now().toISOString() })
        .run();
      this.refill(tx);
    });
  }

  // Null hands the usage back to the automatic rules. Choosing practice when it is full bumps the
  // automatically chosen usage with the lowest priority.
  setStatus(usageId: string, status: UsageStatus | null): void {
    this.db.transaction((tx) => {
      tx.delete(usageStatuses).where(eq(usageStatuses.usageId, usageId)).run();
      const practicing = this.standings(tx).filter((s) => s.state.status === "practicing");
      if (status === "practicing" && practicing.length >= practiceLimit) {
        const bumped = practicing
          .filter((s) => s.slot)
          .toSorted(byPriority)
          .at(-1);
        if (!bumped) throw new Error(`練習中は${practiceLimit}件までです`);
        tx.delete(usageStatuses).where(eq(usageStatuses.usageId, bumped.state.usageId)).run();
      }
      if (status !== null)
        tx.insert(usageStatuses).values({ usageId, status, byLearner: true }).run();
      this.refill(tx);
    });
  }

  // Runs inside the caller's transaction: hands all of `from`'s history and reviews to `into`.
  mergeUsage(tx: BunSQLiteDatabase, from: string, into: string): UsageMove {
    const observationIds = tx
      .select({ id: learningObservations.id })
      .from(learningObservations)
      .where(eq(learningObservations.usageId, from))
      .all()
      .map((o) => o.id);
    this.moveObservations(tx, observationIds, into);
    const reviews = tx
      .select({ id: selfAssessments.id, usageIds: selfAssessments.usageIds })
      .from(selfAssessments)
      .all()
      .filter((a) => a.usageIds.includes(from));
    for (const { id, usageIds } of reviews)
      this.setReviewUsages(tx, id, [...new Set(usageIds.map((u) => (u === from ? into : u)))]);
    const row = tx.select().from(usageStatuses).where(eq(usageStatuses.usageId, from)).get();
    tx.delete(usageStatuses).where(eq(usageStatuses.usageId, from)).run();
    this.refill(tx);
    return { observationIds, reviews, status: row?.byLearner ? row.status : null };
  }

  // Runs inside the caller's transaction: gives back what mergeUsage moved and `into` still holds.
  unmergeUsage(tx: BunSQLiteDatabase, from: string, into: string, move: UsageMove): void {
    tx.update(learningObservations)
      .set({ usageId: from })
      .where(
        and(
          inArray(learningObservations.id, move.observationIds),
          eq(learningObservations.usageId, into),
        ),
      )
      .run();
    for (const { id, usageIds } of move.reviews) this.setReviewUsages(tx, id, usageIds);
    if (move.status)
      tx.insert(usageStatuses)
        .values({ usageId: from, status: move.status, byLearner: true })
        .onConflictDoNothing()
        .run();
    this.refill(tx);
  }

  // Runs inside the caller's transaction: moves the chosen history to `into` and holds what is tied to
  // both, so nothing is counted for both. A review follows the item it was made on.
  splitUsage(
    tx: BunSQLiteDatabase,
    from: string,
    into: string,
    {
      observationIds,
      tiedToBoth,
      usageOfReview,
    }: {
      observationIds: string[];
      tiedToBoth: (o: LearningObservation) => boolean;
      // `from`, `into`, or null when the item is no longer there to tell.
      usageOfReview: (itemId: string) => string | null;
    },
  ): { heldObservations: number; heldReviews: number } {
    const history = this.live(eq(learningObservations.usageId, from), tx).all();
    const chosen = new Set(observationIds);
    this.moveObservations(
      tx,
      history.filter((o) => chosen.has(o.id)).map((o) => o.id),
      into,
    );
    const held = history.filter((o) => !chosen.has(o.id) && tiedToBoth(o)).map((o) => o.id);
    this.moveObservations(tx, held, null);
    let heldReviews = 0;
    for (const { id, itemId, usageIds } of tx.select().from(selfAssessments).all()) {
      const usage = usageIds.includes(from) ? usageOfReview(itemId) : from;
      if (usage === from) continue;
      if (usage === null) heldReviews++;
      this.setReviewUsages(
        tx,
        id,
        usageIds.flatMap((u) => (u !== from ? [u] : usage === null ? [] : [usage])),
      );
    }
    this.refill(tx);
    return { heldObservations: held.length, heldReviews };
  }

  private moveObservations(tx: BunSQLiteDatabase, ids: string[], usageId: string | null) {
    tx.update(learningObservations)
      .set({ usageId })
      .where(inArray(learningObservations.id, ids))
      .run();
  }

  private setReviewUsages(tx: BunSQLiteDatabase, id: string, usageIds: string[]) {
    tx.update(selfAssessments).set({ usageIds }).where(eq(selfAssessments.id, id)).run();
  }

  // At most two practicing usages worth drilling next, most pressing first.
  planCandidates(exclude: string[] = []): PlanCandidate[] {
    const today = this.now().toLocaleDateString("sv-SE");
    const since = new Date(Date.parse(today) - planWindowDays * 86_400_000)
      .toISOString()
      .slice(0, 10);
    return this.standings(this.db)
      .filter((s) => s.state.status === "practicing" && !exclude.includes(s.state.usageId))
      .flatMap((s) => {
        const why = whyPractice(s, since);
        return why
          ? [{ ...why, s, said: s.assessedOn >= since && s.state.selfAssessment === "said" }]
          : [];
      })
      .toSorted(
        (a, b) =>
          Number(a.said) - Number(b.said) ||
          a.tier - b.tier ||
          (b.dates.at(-1) ?? "").localeCompare(a.dates.at(-1) ?? ""),
      )
      .slice(0, planThemeLimit)
      .map(({ s, reason, dates }) => {
        const last = s.history.findLast((o) => o.scene ?? o.intent);
        return {
          usageId: s.state.usageId,
          scene: last?.scene ?? last?.intent ?? null,
          reason,
          dates,
        };
      });
  }

  // Frees the slots of usages that no longer need practice and fills the open ones with candidates.
  // Run it in every transaction that changes history, so the slots always match it.
  refill(tx: BunSQLiteDatabase): void {
    const all = this.standings(tx);
    const freed = all
      .filter((s) => s.slot && s.state.status !== "practicing")
      .map((s) => s.state.usageId);
    if (freed.length > 0)
      tx.delete(usageStatuses).where(inArray(usageStatuses.usageId, freed)).run();
    const open = practiceLimit - all.filter((s) => s.state.status === "practicing").length;
    const next = all
      .filter((s) => s.state.status === "candidate" && !s.state.byLearner)
      .toSorted(byPriority)
      .slice(0, Math.max(open, 0));
    if (next.length > 0)
      tx.insert(usageStatuses)
        .values(
          next.map((s) => ({
            usageId: s.state.usageId,
            status: "practicing" as const,
            byLearner: false,
          })),
        )
        .run();
  }

  // shortcut: reads all history on each write; fine for one learner's years of study, page it if
  // writes get slow.
  private standings(db: BunSQLiteDatabase): Standing[] {
    const histories = Map.groupBy(
      this.live(isNotNull(learningObservations.usageId), db)
        .orderBy(learningObservations.date, sql`rowid`)
        .all(),
      (o) => o.usageId!,
    );
    const assessed = new Map(
      db
        .select()
        .from(selfAssessments)
        .orderBy(selfAssessments.at, sql`rowid`)
        .all()
        .flatMap((a) => a.usageIds.map((id) => [id, a] as const)),
    );
    const rows = new Map(
      db
        .select()
        .from(usageStatuses)
        .all()
        .map((r) => [r.usageId, r]),
    );
    const ids = new Set([...histories.keys(), ...assessed.keys(), ...rows.keys()]);
    return [...ids].map((id) =>
      standing(id, histories.get(id) ?? [], rows.get(id), assessed.get(id)),
    );
  }

  // Stumbles in the date range, newest first, leaving out usages used unprompted since.
  recentMistakes({ since, until }: { since: string; until: string }): LearningObservation[] {
    const inRange = and(
      gte(learningObservations.date, since),
      lte(learningObservations.date, until),
    );
    const rows = this.live(
      and(inRange, inArray(learningObservations.outcome, ["mistaken", "noEnglish"])),
    )
      .orderBy(desc(learningObservations.date), desc(sql`rowid`))
      .all();
    const lastSpontaneous = new Map<string, string>();
    for (const o of this.live(and(inRange, eq(learningObservations.outcome, "used"))).all())
      if (o.usageId && proficiencyOf(o) === "spontaneous") lastSpontaneous.set(o.usageId, o.date);
    return rows.filter((o) => !(o.usageId && (lastSpontaneous.get(o.usageId) ?? "") > o.date));
  }

  // Observations that still count: not taken back, and with evidence left.
  private live(condition: SQL | undefined, db: BunSQLiteDatabase = this.db) {
    return db
      .select()
      .from(learningObservations)
      .where(and(isNull(learningObservations.retractedAt), counted, condition));
  }
}

// One place in the material: a note block or an utterance, however many ways it was marked.
export const placeOf = (s: KnowledgeSource) => ("blockId" in s ? s.blockId : s.utteranceId);

const rank = ({ state }: Standing) =>
  state.selfAssessment === "again" ? 0 : state.selfAssessment === "said" ? 2 : 1;
// Asked to see again first, said at the last review last, otherwise most recently seen first.
const byPriority = (a: Standing, b: Standing) =>
  rank(a) - rank(b) || b.lastSeenOn.localeCompare(a.lastSeenOn);

const planWindowDays = 14;
const planThemeLimit = 2;

// Why a practicing usage is worth a theme, ranked by tier; a single question alone is not enough.
function whyPractice(s: Standing, since: string) {
  if (s.state.selfAssessment === "again" && s.assessedOn >= since)
    return { tier: 0, reason: "復習で「もう一度」を選んだ", dates: [s.assessedOn] };
  const days = [...new Set(s.history.filter(isStumble).map((o) => o.date))];
  if (days.length >= 2 && days.at(-1)! >= since)
    return { tier: 1, reason: "別の日にもつまずいた", dates: days.slice(-3) };
  if (s.state.byLearner) return { tier: 2, reason: "練習したい表現として選んだ", dates: [] };
  const mistaken = s.history.findLast((o) => o.outcome === "mistaken" && o.date >= since);
  if (mistaken) return { tier: 3, reason: "最近、誤った形で言った", dates: [mistaken.date] };
  return null;
}

type Standing = {
  state: { usageId: string } & LearnerState;
  // An automatically filled practice slot.
  slot: boolean;
  lastSeenOn: string;
  history: LearningObservation[];
  // Local date of the last review; empty when never reviewed.
  assessedOn: string;
};

function standing(
  usageId: string,
  history: LearningObservation[],
  row: typeof usageStatuses.$inferSelect | undefined,
  assessment: { rating: SelfAssessment; at: string } | undefined,
): Standing {
  const selfAssessment = assessment?.rating ?? null;
  const state = stateOf(history);
  let status: UsageStatus | null = null;
  if (row?.byLearner) status = row.status;
  else if (isMastered(history)) status = "mastered";
  else if (state.stumbles > 0 || selfAssessment === "again")
    status = row ? "practicing" : "candidate";
  return {
    state: { usageId, ...state, status, byLearner: row?.byLearner ?? false, selfAssessment },
    slot: row !== undefined && !row.byLearner,
    lastSeenOn: history.at(-1)?.date ?? "",
    history,
    assessedOn: assessment ? new Date(assessment.at).toLocaleDateString("sv-SE") : "",
  };
}

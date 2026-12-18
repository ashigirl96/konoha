import { fileURLToPath } from "node:url";

import { and, desc, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  type LabeledObservation,
  type LearnerState,
  type LearningObservation,
  type NewObservation,
  type PlanCandidate,
  type SelfAssessment,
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

export class LearnerService {
  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // Runs inside the caller's transaction so observations land together with the rest of the analysis.
  record(
    tx: BunSQLiteDatabase,
    found: NewObservation[],
  ): { hintRetries: number; noEnglish: number } {
    const ids = found.map(() => crypto.randomUUID());
    const rows = found.map(({ retryOf, ...o }, i) => {
      if (retryOf !== undefined && retryOf >= i)
        throw new Error(`Observation ${i} retries one that does not come before it: ${retryOf}`);
      return { ...o, id: ids[i]!, retryOfId: retryOf === undefined ? null : ids[retryOf]! };
    });
    if (rows.length > 0) tx.insert(learningObservations).values(rows).run();
    this.refill(tx);
    return {
      hintRetries: rows.filter((o) => labelOf(o) === "ヒントで言い直せた").length,
      noEnglish: rows.filter((o) => o.outcome === "noEnglish").length,
    };
  }

  history(usageId: string): LabeledObservation[] {
    return this.db
      .select()
      .from(learningObservations)
      .where(eq(learningObservations.usageId, usageId))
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
      db
        .select()
        .from(learningObservations)
        .where(isNotNull(learningObservations.usageId))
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
    const rows = this.db
      .select()
      .from(learningObservations)
      .where(and(inRange, inArray(learningObservations.outcome, ["mistaken", "noEnglish"])))
      .orderBy(desc(learningObservations.date), desc(sql`rowid`))
      .all();
    const lastSpontaneous = new Map<string, string>();
    for (const o of this.db
      .select()
      .from(learningObservations)
      .where(and(inRange, eq(learningObservations.outcome, "used")))
      .all())
      if (o.usageId && proficiencyOf(o) === "spontaneous") lastSpontaneous.set(o.usageId, o.date);
    return rows.filter((o) => !(o.usageId && (lastSpontaneous.get(o.usageId) ?? "") > o.date));
  }
}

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

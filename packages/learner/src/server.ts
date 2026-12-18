import { fileURLToPath } from "node:url";

import { and, desc, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  type LabeledObservation,
  type LearnerState,
  type LearningObservation,
  type NewObservation,
  type UsageStatus,
  isMastered,
  labelOf,
  practiceLimit,
  proficiencyOf,
  stateOf,
} from "./contract";
import { learningObservations, usageStatuses } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/learner", import.meta.url));

export class LearnerService {
  constructor(private readonly db: BunSQLiteDatabase) {}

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
    const { slot: _, ...state } = this.standing(this.db, usageId, this.history(usageId));
    return state;
  }

  // Every usage that is practicing, waiting for a slot or mastered.
  board(): ({ usageId: string } & LearnerState)[] {
    return this.standings(this.db)
      .filter((s) => s.status !== null)
      .map(({ slot: _, ...s }) => s);
  }

  // Null hands the usage back to the automatic rules. Choosing practice when it is full bumps the
  // automatically chosen usage with the lowest priority.
  setStatus(usageId: string, status: UsageStatus | null): void {
    this.db.transaction((tx) => {
      tx.delete(usageStatuses).where(eq(usageStatuses.usageId, usageId)).run();
      const practicing = this.standings(tx).filter((s) => s.status === "practicing");
      if (status === "practicing" && practicing.length >= practiceLimit) {
        const bumped = practicing
          .filter((s) => s.slot)
          .toSorted(byPriority)
          .at(-1);
        if (!bumped) throw new Error(`練習中は${practiceLimit}件までです`);
        tx.delete(usageStatuses).where(eq(usageStatuses.usageId, bumped.usageId)).run();
      }
      if (status !== null)
        tx.insert(usageStatuses).values({ usageId, status, byLearner: true }).run();
      this.refill(tx);
    });
  }

  // Frees the slots of usages that no longer need practice and fills the open ones with candidates.
  // Run it in every transaction that changes history, so the slots always match it.
  refill(tx: BunSQLiteDatabase): void {
    const all = this.standings(tx);
    const freed = all.filter((s) => s.slot && s.status !== "practicing").map((s) => s.usageId);
    if (freed.length > 0)
      tx.delete(usageStatuses).where(inArray(usageStatuses.usageId, freed)).run();
    const open = practiceLimit - all.filter((s) => s.status === "practicing").length;
    const next = all
      .filter((s) => s.status === "candidate" && !s.byLearner)
      .toSorted(byPriority)
      .slice(0, Math.max(open, 0));
    if (next.length > 0)
      tx.insert(usageStatuses)
        .values(next.map((s) => ({ usageId: s.usageId, status: "practicing", byLearner: false })))
        .run();
  }

  // shortcut: reads all history on each write; fine for one learner's years of study, page it if
  // writes get slow.
  private standings(db: BunSQLiteDatabase) {
    const histories = Map.groupBy(
      db
        .select()
        .from(learningObservations)
        .where(isNotNull(learningObservations.usageId))
        .orderBy(learningObservations.date, sql`rowid`)
        .all(),
      (o) => o.usageId!,
    );
    const ids = new Set([
      ...histories.keys(),
      ...db
        .select({ id: usageStatuses.usageId })
        .from(usageStatuses)
        .all()
        .map((r) => r.id),
    ]);
    return [...ids].map((usageId) => this.standing(db, usageId, histories.get(usageId) ?? []));
  }

  private standing(db: BunSQLiteDatabase, usageId: string, history: LearningObservation[]) {
    const row = db.select().from(usageStatuses).where(eq(usageStatuses.usageId, usageId)).get();
    const state = stateOf(history);
    const status = row?.byLearner
      ? row.status
      : isMastered(history)
        ? "mastered"
        : state.stumbles > 0
          ? row
            ? "practicing"
            : "candidate"
          : null;
    return {
      usageId,
      ...state,
      status,
      byLearner: row?.byLearner ?? false,
      // An automatically filled practice slot.
      slot: row !== undefined && !row.byLearner,
      lastSeenOn: history.at(-1)?.date ?? "",
    };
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

// Most recently seen first.
const byPriority = (a: { lastSeenOn: string }, b: { lastSeenOn: string }) =>
  b.lastSeenOn.localeCompare(a.lastSeenOn);

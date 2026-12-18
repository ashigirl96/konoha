import { fileURLToPath } from "node:url";

import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  type LabeledObservation,
  type LearnerState,
  type LearningObservation,
  type NewObservation,
  labelOf,
  proficiencyOf,
  stateOf,
} from "./contract";
import { learningObservations } from "./schema";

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
    return stateOf(this.history(usageId));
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

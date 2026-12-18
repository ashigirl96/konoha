import { fileURLToPath } from "node:url";

import type { KnowledgeSource } from "@kotoha/knowledge/contract";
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

// An observation whose evidence was all deleted keeps its row, so retries of it keep their label.
const counted = sql`json_array_length(${learningObservations.sources}) > 0`;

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
    return result;
  }

  history(usageId: string): LabeledObservation[] {
    return this.db
      .select()
      .from(learningObservations)
      .where(and(eq(learningObservations.usageId, usageId), counted))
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
      counted,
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

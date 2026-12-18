import { fileURLToPath } from "node:url";

import type { KnowledgeSource } from "@kotoha/knowledge/contract";
import { type SQL, and, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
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
  // The places analyzed are judged anew: an earlier observation of the same usage and outcome at one
  // of them is updated in place (staying retracted if it was), and the rest lose those places.
  record(
    tx: BunSQLiteDatabase,
    found: NewObservation[],
    analyzed: ReadonlySet<string>,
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
          o.usageId === usageId &&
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
    const live = rows.filter((o) => o.retractedAt === null);
    return {
      hintRetries: live.filter((o) => labelOf(o) === "ヒントで言い直せた").length,
      noEnglish: live.filter((o) => o.outcome === "noEnglish").length,
    };
  }

  // Takes a judgment back, so it counts nowhere and analyzing the same place again won't restore it.
  retract(id: string, tx: BunSQLiteDatabase = this.db) {
    tx.update(learningObservations)
      .set({ retractedAt: new Date().toISOString() })
      .where(eq(learningObservations.id, id))
      .run();
  }

  // Takes back the stumbles on these usages that rest on any of these places.
  retractMistakes(tx: BunSQLiteDatabase, usageIds: string[], places: ReadonlySet<string>) {
    const mistakes = this.live(
      and(
        inArray(learningObservations.usageId, usageIds),
        eq(learningObservations.outcome, "mistaken"),
      ),
      tx,
    ).all();
    for (const o of mistakes)
      if (o.sources.some((s) => places.has(placeOf(s)))) this.retract(o.id, tx);
  }

  history(usageId: string): LabeledObservation[] {
    return this.live(eq(learningObservations.usageId, usageId))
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

  // Observations the learner has not taken back.
  private live(condition: SQL | undefined, db: BunSQLiteDatabase = this.db) {
    return db
      .select()
      .from(learningObservations)
      .where(and(isNull(learningObservations.retractedAt), condition));
  }
}

// One place in the material: a note block or an utterance, however many ways it was marked.
export const placeOf = (s: KnowledgeSource) => ("blockId" in s ? s.blockId : s.utteranceId);

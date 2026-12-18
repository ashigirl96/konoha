import { fileURLToPath } from "node:url";

import { type AnyColumn, and, desc, eq, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import type { KnowledgeItem, KnowledgeKind, NewKnowledge } from "./contract";
import { knowledgeItems } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/knowledge", import.meta.url));

export class KnowledgeService {
  constructor(private readonly db: BunSQLiteDatabase) {}

  search({ kind, query = "" }: { kind?: KnowledgeKind; query?: string }): KnowledgeItem[] {
    const needle = query.trim().toLowerCase();
    const contains = (column: AnyColumn) => sql`instr(lower(${column}), ${needle}) > 0`;
    return this.db
      .select()
      .from(knowledgeItems)
      .where(
        and(
          kind && eq(knowledgeItems.kind, kind),
          needle
            ? or(contains(knowledgeItems.headword), contains(knowledgeItems.meaning))
            : undefined,
        ),
      )
      .orderBy(desc(sql`rowid`))
      .all();
  }

  get(id: string): KnowledgeItem | null {
    return this.db.select().from(knowledgeItems).where(eq(knowledgeItems.id, id)).get() ?? null;
  }

  // Runs inside the caller's transaction so knowledge lands together with the rest of the analysis.
  record(tx: BunSQLiteDatabase, findings: NewKnowledge[]): { created: number; reappeared: number } {
    let created = 0;
    let reappeared = 0;
    for (const { existingItemId, correction, ...finding } of findings) {
      const corrections = correction ? [correction] : [];
      if (existingItemId === undefined) {
        tx.insert(knowledgeItems)
          .values({
            ...finding,
            id: crypto.randomUUID(),
            corrections,
          })
          .run();
        created++;
        continue;
      }
      const existing = tx
        .select()
        .from(knowledgeItems)
        .where(eq(knowledgeItems.id, existingItemId))
        .get();
      if (!existing) throw new Error(`Unknown Knowledge Item: ${existingItemId}`);
      tx.update(knowledgeItems)
        .set({
          examples: [...new Set([...existing.examples, ...finding.examples])],
          corrections: [...existing.corrections, ...corrections],
          sources: [...existing.sources, ...finding.sources],
        })
        .where(eq(knowledgeItems.id, existingItemId))
        .run();
      reappeared++;
    }
    return { created, reappeared };
  }
}

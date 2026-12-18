import { fileURLToPath } from "node:url";

import { type AnyColumn, and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import type {
  KnowledgeItem,
  KnowledgeKind,
  KnowledgeSource,
  NewKnowledge,
  Usage,
} from "./contract";
import { deletedKnowledgeItems, knowledgeItemUsages, knowledgeItems, usages } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/knowledge", import.meta.url));

export class KnowledgeService {
  constructor(private readonly db: BunSQLiteDatabase) {}

  search({ kind, query = "" }: { kind?: KnowledgeKind; query?: string }): KnowledgeItem[] {
    const needle = query.trim().toLowerCase();
    const contains = (column: AnyColumn) => sql`instr(lower(${column}), ${needle}) > 0`;
    return this.withUsages(
      this.db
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
        .all(),
    );
  }

  get(id: string): KnowledgeItem | null {
    return (
      this.withUsages(
        this.db.select().from(knowledgeItems).where(eq(knowledgeItems.id, id)).all(),
      )[0] ?? null
    );
  }

  usages(ids: string[]): Usage[] {
    return this.db.select().from(usages).where(inArray(usages.id, ids)).all();
  }

  // Runs inside the caller's transaction; returns each usage's ID in the order given.
  recordUsages(
    tx: BunSQLiteDatabase,
    found: { existingUsageId?: string; pattern: string; meaning: string }[],
  ): string[] {
    return found.map(({ existingUsageId, pattern, meaning }) => {
      if (existingUsageId === undefined) {
        const id = crypto.randomUUID();
        tx.insert(usages).values({ id, pattern, meaning }).run();
        return id;
      }
      if (!tx.select().from(usages).where(eq(usages.id, existingUsageId)).get())
        throw new Error(`Unknown Usage: ${existingUsageId}`);
      return existingUsageId;
    });
  }

  private withUsages(rows: (typeof knowledgeItems.$inferSelect)[]): KnowledgeItem[] {
    const links = this.db
      .select({ itemId: knowledgeItemUsages.itemId, usage: usages })
      .from(knowledgeItemUsages)
      .innerJoin(usages, eq(knowledgeItemUsages.usageId, usages.id))
      .where(
        inArray(
          knowledgeItemUsages.itemId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(sql`${knowledgeItemUsages}.rowid`)
      .all();
    const usagesOf = Map.groupBy(links, (l) => l.itemId);
    return rows.map((row) => ({
      ...row,
      usages: (usagesOf.get(row.id) ?? []).map((l): Usage => l.usage),
    }));
  }

  // Runs inside the caller's transaction; items stay in the library with whatever evidence is left.
  forgetSources(
    tx: BunSQLiteDatabase,
    gone: (s: KnowledgeSource) => boolean,
  ): { sources: number; items: number } {
    let sources = 0;
    let items = 0;
    for (const item of tx.select().from(knowledgeItems).all()) {
      const kept = item.sources.filter((s) => !gone(s));
      if (kept.length === item.sources.length) continue;
      sources += item.sources.length - kept.length;
      items++;
      tx.update(knowledgeItems).set({ sources: kept }).where(eq(knowledgeItems.id, item.id)).run();
    }
    return { sources, items };
  }

  itemDeletionImpact(id: string): { sources: number; usages: number } {
    const item = this.get(id);
    if (!item) throw new Error(`Unknown Knowledge Item: ${id}`);
    return { sources: item.sources.length, usages: item.usages.length };
  }

  deleteItem(id: string) {
    this.db.transaction((tx) => this.delete(tx, [id]));
  }

  // Runs inside the caller's transaction. Usages stay, since other items may share them.
  delete(tx: BunSQLiteDatabase, ids: string[]) {
    const items = tx.select().from(knowledgeItems).where(inArray(knowledgeItems.id, ids)).all();
    if (items.length === 0) return;
    tx.insert(deletedKnowledgeItems)
      .values(items.map((i) => ({ id: i.id, match: matchOf(i), sourceIds: i.sources.map(idOf) })))
      .run();
    tx.delete(knowledgeItemUsages).where(inArray(knowledgeItemUsages.itemId, ids)).run();
    tx.delete(knowledgeItems).where(inArray(knowledgeItems.id, ids)).run();
  }

  // Items whose headword, examples or corrections read the same as one of the sentences.
  withSameText(same: (text: string) => boolean): { id: string; headword: string }[] {
    return this.db
      .select()
      .from(knowledgeItems)
      .all()
      .filter((i) =>
        [
          i.headword,
          ...i.examples,
          ...i.corrections.flatMap((c) => [c.original, c.corrected]),
        ].some(same),
      )
      .map(({ id, headword }) => ({ id, headword }));
  }

  // Runs inside the caller's transaction so knowledge lands together with the rest of the analysis.
  record(tx: BunSQLiteDatabase, findings: NewKnowledge[]): { created: number; reappeared: number } {
    let created = 0;
    let reappeared = 0;
    const deleted = tx.select().from(deletedKnowledgeItems).all();
    for (const { existingItemId, correction, usageIds, ...found } of findings) {
      // A deleted item is not added to, nor recreated from the evidence it had.
      if (deleted.some((d) => d.id === existingItemId)) continue;
      const usedUp = new Set(
        deleted.filter((d) => d.match === matchOf(found)).flatMap((d) => d.sourceIds),
      );
      const finding = { ...found, sources: found.sources.filter((s) => !usedUp.has(idOf(s))) };
      if (finding.sources.length === 0) continue;
      const corrections = correction ? [correction] : [];
      const link = (itemId: string) =>
        usageIds.length > 0 &&
        tx
          .insert(knowledgeItemUsages)
          .values(usageIds.map((usageId) => ({ itemId, usageId })))
          .onConflictDoNothing()
          .run();
      if (existingItemId === undefined) {
        const id = crypto.randomUUID();
        tx.insert(knowledgeItems)
          .values({ ...finding, id, corrections })
          .run();
        link(id);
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
      link(existingItemId);
      reappeared++;
    }
    return { created, reappeared };
  }
}

const idOf = (s: KnowledgeSource) => ("blockId" in s ? s.blockId : s.utteranceId);
const matchOf = (i: { kind: KnowledgeKind; headword: string }) =>
  new Bun.CryptoHasher("sha256")
    .update(`${i.kind}\n${i.headword.trim().toLowerCase()}`)
    .digest("hex");

import { fileURLToPath } from "node:url";

import { type AnyColumn, and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  type EditableField,
  KnowledgeEdit,
  type KnowledgeItem,
  type KnowledgeKind,
  type Correction,
  type KnowledgeSource,
  type NewKnowledge,
  type Usage,
} from "./contract";
import { knowledgeItemUsages, knowledgeItems, usages } from "./schema";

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

  // Applies the learner's version of the given fields and keeps them from later analysis.
  edit(id: string, input: unknown): KnowledgeItem {
    const edit = KnowledgeEdit.parse(input);
    const item = this.get(id);
    if (!item) throw new Error(`Unknown Knowledge Item: ${id}`);
    const fields = Object.keys(edit) as EditableField[];
    this.db
      .update(knowledgeItems)
      .set({ ...edit, editedFields: [...new Set([...item.editedFields, ...fields])] })
      .where(eq(knowledgeItems.id, id))
      .run();
    return this.get(id)!;
  }

  // Hands a field back to analysis; its value stays until the next analysis of the item.
  unprotect(id: string, field: EditableField): KnowledgeItem {
    const item = this.get(id);
    if (!item) throw new Error(`Unknown Knowledge Item: ${id}`);
    this.db
      .update(knowledgeItems)
      .set({ editedFields: item.editedFields.filter((f) => f !== field) })
      .where(eq(knowledgeItems.id, id))
      .run();
    return this.get(id)!;
  }

  // Runs inside the caller's transaction. Returns the item's usages and the places it rests on, so
  // the caller can take back the stumbles the correction stood for.
  retractCorrection(
    tx: BunSQLiteDatabase,
    id: string,
    correction: Correction,
  ): { usageIds: string[]; sources: KnowledgeSource[] } {
    const item = tx.select().from(knowledgeItems).where(eq(knowledgeItems.id, id)).get();
    if (!item) throw new Error(`Unknown Knowledge Item: ${id}`);
    const same = sameCorrection(correction);
    tx.update(knowledgeItems)
      .set({
        corrections: item.corrections.filter((c) => !same(c)),
        retractedCorrections: [...item.retractedCorrections.filter((c) => !same(c)), correction],
      })
      .where(eq(knowledgeItems.id, id))
      .run();
    const usageIds = tx
      .select({ usageId: knowledgeItemUsages.usageId })
      .from(knowledgeItemUsages)
      .where(eq(knowledgeItemUsages.itemId, id))
      .all()
      .map((l) => l.usageId);
    return { usageIds, sources: item.sources };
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
    return rows.map((row) => {
      const { retractedCorrections: _, ...item } = row;
      return { ...item, usages: (usagesOf.get(row.id) ?? []).map((l): Usage => l.usage) };
    });
  }

  // Runs inside the caller's transaction so knowledge lands together with the rest of the analysis.
  record(tx: BunSQLiteDatabase, findings: NewKnowledge[]): { created: number; reappeared: number } {
    let created = 0;
    let reappeared = 0;
    for (const { existingItemId, correction, usageIds, ...finding } of findings) {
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
      // Read in this transaction, so an edit made while Claude was thinking still wins.
      const kept = new Set(existing.editedFields);
      tx.update(knowledgeItems)
        .set({
          kind: kept.has("kind") ? existing.kind : finding.kind,
          meaning: kept.has("meaning") ? existing.meaning : finding.meaning,
          examples: [...new Set([...existing.examples, ...finding.examples])],
          corrections: kept.has("corrections")
            ? existing.corrections
            : [
                ...existing.corrections,
                ...corrections.filter(
                  (c) =>
                    ![...existing.corrections, ...existing.retractedCorrections].some(
                      sameCorrection(c),
                    ),
                ),
              ],
          sources: mergeSources(existing.sources, finding.sources),
        })
        .where(eq(knowledgeItems.id, existingItemId))
        .run();
      link(existingItemId);
      reappeared++;
    }
    return { created, reappeared };
  }
}

const sameCorrection = (a: Correction) => (b: Correction) =>
  a.original === b.original && a.corrected === b.corrected;

// A place analyzed again replaces what it read last time instead of being cited twice.
function mergeSources(old: KnowledgeSource[], found: KnowledgeSource[]): KnowledgeSource[] {
  const place = (s: KnowledgeSource) => ("blockId" in s ? s.blockId : s.utteranceId);
  const latest = new Map(found.map((s) => [place(s), s]));
  return [
    ...old.map((s) => latest.get(place(s)) ?? s),
    ...found.filter((s) => !old.some((o) => place(o) === place(s))),
  ];
}

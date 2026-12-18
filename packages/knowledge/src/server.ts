import { fileURLToPath } from "node:url";

import { type AnyColumn, and, desc, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  type EditableField,
  KnowledgeEdit,
  type KnowledgeItem,
  type KnowledgeKind,
  type Correction,
  type ItemMove,
  type KnowledgeSource,
  type NewKnowledge,
  type Usage,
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

  // The items that practice the usage, newest first.
  linkedTo(usageId: string): KnowledgeItem[] {
    return this.withUsages(
      this.db
        .select(getTableColumns(knowledgeItems))
        .from(knowledgeItems)
        .innerJoin(knowledgeItemUsages, eq(knowledgeItemUsages.itemId, knowledgeItems.id))
        .where(eq(knowledgeItemUsages.usageId, usageId))
        .orderBy(desc(sql`${knowledgeItems}.rowid`))
        .all(),
    );
  }

  // Runs inside the caller's transaction: moves the links of the given items (all of `from`'s when
  // none are given) over to `into`.
  moveItems(tx: BunSQLiteDatabase, from: string, into: string, itemIds?: string[]): ItemMove {
    const linkedTo = (usageId: string, among?: string[]) =>
      tx
        .select({ itemId: knowledgeItemUsages.itemId })
        .from(knowledgeItemUsages)
        .where(
          and(
            eq(knowledgeItemUsages.usageId, usageId),
            among && inArray(knowledgeItemUsages.itemId, among),
          ),
        )
        .all()
        .map((l) => l.itemId);
    const moved = linkedTo(from, itemIds);
    if (moved.length === 0) return { itemIds: [], hadInto: [] };
    const hadInto = linkedTo(into, moved);
    tx.delete(knowledgeItemUsages)
      .where(and(eq(knowledgeItemUsages.usageId, from), inArray(knowledgeItemUsages.itemId, moved)))
      .run();
    tx.insert(knowledgeItemUsages)
      .values(moved.map((itemId) => ({ itemId, usageId: into })))
      .onConflictDoNothing()
      .run();
    return { itemIds: moved, hadInto };
  }

  // Runs inside the caller's transaction: moves back the items still linked to `into`.
  unmoveItems(tx: BunSQLiteDatabase, from: string, into: string, { itemIds, hadInto }: ItemMove) {
    const back = this.moveItems(tx, into, from, itemIds).itemIds;
    const keep = back.filter((id) => hadInto.includes(id));
    if (keep.length > 0)
      tx.insert(knowledgeItemUsages)
        .values(keep.map((itemId) => ({ itemId, usageId: into })))
        .onConflictDoNothing()
        .run();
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
  // An item is never linked to a usage the learner pulled apart from one it is linked to.
  record(
    tx: BunSQLiteDatabase,
    findings: NewKnowledge[],
    apart: (a: string, b: string) => boolean = () => false,
  ): { created: number; reappeared: number } {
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
      const link = (itemId: string) => {
        const linked = tx
          .select({ usageId: knowledgeItemUsages.usageId })
          .from(knowledgeItemUsages)
          .where(eq(knowledgeItemUsages.itemId, itemId))
          .all();
        const wanted = usageIds.filter((u) => !linked.some((l) => apart(u, l.usageId)));
        if (wanted.length > 0)
          tx.insert(knowledgeItemUsages)
            .values(wanted.map((usageId) => ({ itemId, usageId })))
            .onConflictDoNothing()
            .run();
      };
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

const idOf = (s: KnowledgeSource) => ("blockId" in s ? s.blockId : s.utteranceId);
const matchOf = (i: { kind: KnowledgeKind; headword: string }) =>
  new Bun.CryptoHasher("sha256")
    .update(`${i.kind}\n${i.headword.trim().toLowerCase()}`)
    .digest("hex");
const sameCorrection = (a: Correction) => (b: Correction) =>
  a.original === b.original && a.corrected === b.corrected;

// A place analyzed again replaces what it read last time instead of being cited twice.
function mergeSources(old: KnowledgeSource[], found: KnowledgeSource[]): KnowledgeSource[] {
  const latest = new Map(found.map((s) => [idOf(s), s]));
  return [
    ...old.map((s) => latest.get(idOf(s)) ?? s),
    ...found.filter((s) => !old.some((o) => idOf(o) === idOf(s))),
  ];
}

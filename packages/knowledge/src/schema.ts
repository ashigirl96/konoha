import { sql } from "drizzle-orm";
import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { Correction, EditableField, KnowledgeKind, KnowledgeSource } from "./contract";

export const knowledgeItems = sqliteTable("knowledge_items", {
  id: text("id").primaryKey(),
  kind: text("kind").$type<KnowledgeKind>().notNull(),
  headword: text("headword").notNull(),
  meaning: text("meaning").notNull(),
  examples: text("examples", { mode: "json" }).$type<string[]>().notNull(),
  corrections: text("corrections", { mode: "json" }).$type<Correction[]>().notNull(),
  sources: text("sources", { mode: "json" }).$type<KnowledgeSource[]>().notNull(),
  // Fields the learner set by hand; analysis leaves them alone until they are handed back.
  editedFields: text("edited_fields", { mode: "json" })
    .$type<EditableField[]>()
    .notNull()
    .default(sql`'[]'`),
  // Corrections the learner took back; analysis never adds them again.
  retractedCorrections: text("retracted_corrections", { mode: "json" })
    .$type<Correction[]>()
    .notNull()
    .default(sql`'[]'`),
});

export const usages = sqliteTable("usages", {
  id: text("id").primaryKey(),
  pattern: text("pattern").notNull(),
  meaning: text("meaning").notNull(),
});

export const knowledgeItemUsages = sqliteTable(
  "knowledge_item_usages",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => knowledgeItems.id),
    usageId: text("usage_id")
      .notNull()
      .references(() => usages.id),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.usageId] })],
);

// What re-analysis needs to keep a deleted item from coming back, without keeping its text.
export const deletedKnowledgeItems = sqliteTable("deleted_knowledge_items", {
  id: text("id").primaryKey(),
  // A hash of the kind and headword, so a new finding of the same item can be recognized.
  match: text("match").notNull(),
  // The note block and utterance IDs it rested on.
  sourceIds: text("source_ids", { mode: "json" }).$type<string[]>().notNull(),
});

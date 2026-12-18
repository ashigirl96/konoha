import { sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { Correction, KnowledgeKind, KnowledgeSource } from "./contract";

export const knowledgeItems = sqliteTable("knowledge_items", {
  id: text("id").primaryKey(),
  kind: text("kind").$type<KnowledgeKind>().notNull(),
  headword: text("headword").notNull(),
  meaning: text("meaning").notNull(),
  examples: text("examples", { mode: "json" }).$type<string[]>().notNull(),
  corrections: text("corrections", { mode: "json" }).$type<Correction[]>().notNull(),
  sources: text("sources", { mode: "json" }).$type<KnowledgeSource[]>().notNull(),
});

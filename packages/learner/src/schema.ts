import type { KnowledgeSource } from "@kotoha/knowledge/contract";
import { type AnySQLiteColumn, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { Outcome, Section, Support } from "./contract";

export const learningObservations = sqliteTable("learning_observations", {
  id: text("id").primaryKey(),
  date: text("date").notNull(),
  sessionId: text("session_id").notNull(),
  usageId: text("usage_id"),
  section: text("section").$type<Section>(),
  outcome: text("outcome").$type<Outcome>().notNull(),
  support: text("support").$type<Support>().notNull(),
  retryOfId: text("retry_of_id").references((): AnySQLiteColumn => learningObservations.id),
  intent: text("intent"),
  scene: text("scene"),
  sources: text("sources", { mode: "json" }).$type<KnowledgeSource[]>().notNull(),
  // Set when the learner took the judgment back; it then counts nowhere and is never filed again.
  retractedAt: text("retracted_at"),
});

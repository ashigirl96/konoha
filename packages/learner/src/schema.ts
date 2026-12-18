import type { KnowledgeSource } from "@kotoha/knowledge/contract";
import { type AnySQLiteColumn, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { Outcome, SelfAssessment, Section, Support, UsageStatus } from "./contract";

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

// A usage without a row is a candidate or not yet practiced; rows not chosen by the learner are
// the practice slots filled automatically.
export const usageStatuses = sqliteTable("usage_statuses", {
  usageId: text("usage_id").primaryKey(),
  status: text("status").$type<UsageStatus>().notNull(),
  byLearner: integer("by_learner", { mode: "boolean" }).notNull(),
});

export const selfAssessments = sqliteTable("self_assessments", {
  id: text("id").primaryKey(),
  itemId: text("item_id").notNull(),
  usageIds: text("usage_ids", { mode: "json" }).$type<string[]>().notNull(),
  rating: text("rating").$type<SelfAssessment>().notNull(),
  at: text("at").notNull(),
});

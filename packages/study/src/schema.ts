import type { AnalysisInput } from "@kotoha/analysis/contract";
import type { ItemMove, KnowledgeSource } from "@kotoha/knowledge/contract";
import type { UsageMove } from "@kotoha/learner/contract";
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { AnalysisRun, AnalysisSummary, ExternalSend, PracticeTheme } from "./contract";

export const studySessions = sqliteTable("study_sessions", {
  id: text("id").primaryKey(),
  date: text("date").notNull(),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
  practicePlanId: text("practice_plan_id"),
});

export const practicePlans = sqliteTable("practice_plans", {
  id: text("id").primaryKey(),
  createdAt: text("created_at").notNull(),
  edited: integer("edited", { mode: "boolean" }).notNull(),
  // The generated plan an edit started from; a newer generated plan is then a proposal.
  basedOn: text("based_on"),
  themes: text("themes", { mode: "json" }).$type<PracticeTheme[]>().notNull(),
  // Usages the learner took out, which regenerating keeps out.
  excluded: text("excluded", { mode: "json" }).$type<string[]>().notNull(),
  chat: text("chat").notNull(),
  practice: text("practice"),
  // Set on edits the learner gave up for a newer generated plan.
  discardedAt: text("discarded_at"),
});

export const analysisRuns = sqliteTable("analysis_runs", {
  id: text("id").primaryKey(),
  sessionId: text("session_id")
    .notNull()
    .references(() => studySessions.id),
  noteVersion: integer("note_version").notNull(),
  // The note text as it was analyzed, so later edits never change what this run saw.
  input: text("input", { mode: "json" }).$type<AnalysisInput>().notNull(),
  status: text("status").$type<AnalysisRun["status"]>().notNull(),
  summary: text("summary", { mode: "json" }).$type<AnalysisSummary>(),
  error: text("error"),
  // Held fragments this run analyzes again; they are settled when it succeeds.
  reanalyzes: text("reanalyzes", { mode: "json" }).$type<string[]>(),
});

// What a run could not settle; it waits for the learner until a later run takes it over.
export const heldFragments = sqliteTable("held_fragments", {
  id: text("id").primaryKey(),
  runId: text("run_id")
    .notNull()
    .references(() => analysisRuns.id),
  excerpt: text("excerpt").notNull(),
  reason: text("reason").notNull(),
  sources: text("sources", { mode: "json" }).$type<KnowledgeSource[]>().notNull(),
  settledByRunId: text("settled_by_run_id").references(() => analysisRuns.id),
});

export const externalSends = sqliteTable("external_sends", {
  id: text("id").primaryKey(),
  sentAt: text("sent_at").notNull(),
  destination: text("destination").$type<ExternalSend["destination"]>().notNull(),
  scope: text("scope", { mode: "json" }).$type<ExternalSend["scope"]>().notNull(),
});

// An analysis merged one usage into another; what moved is kept so the learner can undo it.
export const usageMerges = sqliteTable("usage_merges", {
  id: text("id").primaryKey(),
  fromUsageId: text("from_usage_id").notNull(),
  intoUsageId: text("into_usage_id").notNull(),
  items: text("items", { mode: "json" }).$type<ItemMove>().notNull(),
  history: text("history", { mode: "json" }).$type<UsageMove>().notNull(),
  mergedAt: text("merged_at").notNull(),
});

// Usages the learner pulled apart, by undoing a merge or splitting one; analysis never merges them.
export const usageSplits = sqliteTable(
  "usage_splits",
  {
    fromUsageId: text("from_usage_id").notNull(),
    intoUsageId: text("into_usage_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.fromUsageId, t.intoUsageId] })],
);

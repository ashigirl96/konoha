import type { AnalysisInput } from "@kotoha/analysis/contract";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { AnalysisRun, AnalysisSummary, PracticeTheme } from "./contract";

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
});

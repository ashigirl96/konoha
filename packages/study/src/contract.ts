import { z } from "zod";

export const StudySession = z.object({
  id: z.string(),
  date: z.iso.date(),
  startedAt: z.iso.datetime(),
  // The last time "学習を終える" was pressed; null until then.
  endedAt: z.iso.datetime().nullable(),
  // The Practice Plan GPT-Live last got on 練習に移る in this study.
  practicePlanId: z.string().nullable(),
});
export type StudySession = z.infer<typeof StudySession>;

export const AnalysisSummary = z.object({
  // Absent on runs saved before Learning Observations were recorded.
  hintRetries: z.number().int().nonnegative().optional(),
  noEnglish: z.number().int().nonnegative().optional(),
  newItems: z.number().int().nonnegative(),
  reappearedItems: z.number().int().nonnegative(),
  corrections: z.number().int().nonnegative(),
});
export type AnalysisSummary = z.infer<typeof AnalysisSummary>;

export const AnalysisRun = z.object({
  id: z.string(),
  sessionId: z.string(),
  noteVersion: z.number().int().nonnegative(),
  status: z.enum(["pending", "running", "succeeded", "failed", "interrupted"]),
  summary: AnalysisSummary.nullable(),
  error: z.string().nullable(),
});
export type AnalysisRun = z.infer<typeof AnalysisRun>;

export const StudyHistoryEntry = StudySession.extend({ analysisRun: AnalysisRun.nullable() });
export type StudyHistoryEntry = z.infer<typeof StudyHistoryEntry>;

export const PracticeTheme = z.object({
  usageId: z.string(),
  pattern: z.string(),
  meaning: z.string(),
  scene: z.string().nullable(),
  reason: z.string(),
  dates: z.array(z.iso.date()),
});
export type PracticeTheme = z.infer<typeof PracticeTheme>;

// shortcut: counts characters, not the 500 tokens GPT-Live takes per instructions append; count
// tokens if edited plans get rejected.
export const practiceTextLimit = 450;

export const PracticePlanText = z.object({
  // How to run the free conversation; the app's own chat comes from the conversation settings.
  chat: z.string().max(2000),
  // What GPT-Live gets on 練習に移る; null while there is nothing to practice.
  practice: z.string().max(practiceTextLimit).nullable(),
});
export type PracticePlanText = z.infer<typeof PracticePlanText>;

export const PracticePlan = PracticePlanText.extend({
  // Null for the fixed free-conversation plan used until one is made.
  id: z.string().nullable(),
  createdAt: z.iso.datetime().nullable(),
  themes: z.array(PracticeTheme),
  edited: z.boolean(),
});
export type PracticePlan = z.infer<typeof PracticePlan>;

export const PracticePlanState = z.object({
  // The plan the next conversation uses.
  current: PracticePlan,
  // A plan generated after the learner's edit, which it never overwrites.
  proposal: PracticePlan.nullable(),
  // Why the plan after the last analysis could not be made.
  error: z.string().nullable(),
});
export type PracticePlanState = z.infer<typeof PracticePlanState>;

// The body to paste into an external ChatGPT: chat first, then how to practice.
export const copyTextOf = (plan: PracticePlanText) =>
  [plan.chat, plan.practice].filter(Boolean).join("\n\n");

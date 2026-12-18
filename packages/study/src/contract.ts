import { z } from "zod";

export const StudySession = z.object({
  id: z.string(),
  date: z.iso.date(),
  startedAt: z.iso.datetime(),
  // The last time "学習を終える" was pressed; null until then.
  endedAt: z.iso.datetime().nullable(),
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

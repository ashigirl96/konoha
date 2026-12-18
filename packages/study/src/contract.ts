import { z } from "zod";

export const StudySession = z.object({
  id: z.string(),
  date: z.iso.date(),
  startedAt: z.iso.datetime(),
});
export type StudySession = z.infer<typeof StudySession>;

export const AnalysisSummary = z.object({
  newItems: z.number().int().nonnegative(),
  reappearedItems: z.number().int().nonnegative(),
  corrections: z.number().int().nonnegative(),
});
export type AnalysisSummary = z.infer<typeof AnalysisSummary>;

export const AnalysisRun = z.object({
  id: z.string(),
  sessionId: z.string(),
  noteVersion: z.number().int().nonnegative(),
  status: z.enum(["pending", "running", "succeeded", "failed"]),
  summary: AnalysisSummary.nullable(),
  error: z.string().nullable(),
});
export type AnalysisRun = z.infer<typeof AnalysisRun>;

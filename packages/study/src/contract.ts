import { KnowledgeSource } from "@kotoha/knowledge/contract";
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

// A fragment the analysis could not settle, kept with the original text until it is analyzed again.
export const HeldFragment = z.object({
  id: z.string(),
  // incomplete: a line cut off by a dropped call; lookup_failed; or the analyzer's own reason.
  reason: z.string(),
  excerpt: z.string(),
  sources: z.array(KnowledgeSource),
});
export type HeldFragment = z.infer<typeof HeldFragment>;

export const StudyHistoryEntry = StudySession.extend({
  analysisRun: AnalysisRun.nullable(),
  held: z.array(HeldFragment),
});
export type StudyHistoryEntry = z.infer<typeof StudyHistoryEntry>;

// A whole conversation of one study, or the whole note of one day.
export type DeletionTarget =
  | { type: "conversation"; sessionId: string }
  | { type: "note"; date: string };

// Remaining items and note blocks holding the same sentence, which the learner may delete as well.
export type DeletionScope = {
  itemIds: string[];
  noteBlocks: { date: string; blockId: string }[];
};

export type DeletionImpact = {
  // Evidence removed from review items and learning history.
  sources: number;
  items: number;
  observations: number;
  // Learning history left with no evidence, so it no longer counts.
  excludedObservations: number;
  sameText: {
    items: { id: string; headword: string }[];
    noteBlocks: { date: string; blockId: string; text: string }[];
  };
};

// One request that carried the learner's data out of the device: when, to whom, and what part.
// Only IDs and counts are kept, never the text sent or the credentials used.
export type ExternalSend = {
  id: string;
  sentAt: string;
  destination: "openai" | "anthropic";
  scope:
    | { kind: "liveSession"; studySessionId: string; date: string }
    | {
        kind: "analysis";
        studySessionId: string;
        date: string;
        noteBlocks: number;
        utterances: number;
        bookmarks: number;
      };
};

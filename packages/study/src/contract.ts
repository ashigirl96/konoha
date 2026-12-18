import { type KnowledgeItem, KnowledgeSource, type Usage } from "@kotoha/knowledge/contract";
import type { LabeledObservation } from "@kotoha/learner/contract";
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

// A new usage made from the chosen items and history of one that mixed two senses.
export const UsageSplit = z.object({
  pattern: z.string().trim().min(1),
  meaning: z.string().trim().min(1),
  itemIds: z.array(z.string()),
  observationIds: z.array(z.string()),
});
export type UsageSplit = z.infer<typeof UsageSplit>;

// What the usage screen offers to split off, and the usages analysis merged into it.
export type UsageParts = {
  items: KnowledgeItem[];
  observations: LabeledObservation[];
  merges: { id: string; usage: Usage }[];
};

// Held history counts for neither usage until analysis reads its place again.
export type SplitOutcome = { usage: Usage; heldObservations: number; heldReviews: number };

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

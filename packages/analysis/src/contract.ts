import { z } from "zod";

export const AnalysisInput = z.object({
  date: z.iso.date(),
  noteBlocks: z.array(z.object({ id: z.string(), text: z.string() })),
  // In the order they were said; a possibly incomplete one was cut off by a dropped call.
  utterances: z.array(
    z.object({
      id: z.string(),
      speaker: z.enum(["learner", "partner"]),
      text: z.string(),
      possiblyIncomplete: z.boolean(),
      // Absent means chat: only practice is marked.
      section: z.enum(["chat", "practice"]).optional(),
    }),
  ),
  // Utterances the learner marked to remember; the ones around each give it context.
  bookmarks: z.array(z.object({ id: z.string(), utteranceId: z.string() })),
});
export type AnalysisInput = z.infer<typeof AnalysisInput>;

// The evidence a finding rests on.
export const Source = z.discriminatedUnion("type", [
  z.object({ type: z.literal("note"), blockId: z.string() }),
  z.object({ type: z.literal("utterance"), utteranceId: z.string() }),
]);
export type Source = z.infer<typeof Source>;

export const KnowledgeKind = z.enum(["word", "phrase", "example", "distinction"]);

export const Correction = z.object({
  original: z.string(),
  corrected: z.string(),
  reason: z.string(),
});

export const KnowledgeFinding = z.object({
  // Set when lookup showed the same expression in the same sense is already a Knowledge Item.
  existingItemId: z.string().optional(),
  kind: KnowledgeKind,
  headword: z.string().min(1),
  meaning: z.string().min(1),
  examples: z.array(z.string()),
  correction: Correction.optional(),
  // Keys of this result's usages the item practices.
  usageKeys: z.array(z.string()).default([]),
  sources: z.array(Source).min(1),
});
export type KnowledgeFinding = z.infer<typeof KnowledgeFinding>;

// A candidate the analysis could not settle; it is kept out of the library.
export const HeldCandidate = z.object({
  excerpt: z.string(),
  reason: z.string(),
  sources: z.array(Source).min(1),
});
export type HeldCandidate = z.infer<typeof HeldCandidate>;

// One sense of an expression, the unit practice and proficiency are counted in.
export const UsageFinding = z.object({
  // Names the usage within this result so items and observations can point at it.
  key: z.string().min(1),
  // Set when lookup showed this usage already exists.
  existingUsageId: z.string().optional(),
  // Other existing usages lookup showed are this same one; they are merged into existingUsageId.
  mergeUsageIds: z.array(z.string()).optional(),
  pattern: z.string().min(1),
  meaning: z.string().min(1),
});

export const Outcome = z.enum(["used", "mistaken", "noEnglish", "understood", "alternative"]);
export type Outcome = z.infer<typeof Outcome>;
export const Support = z.enum(["none", "guided", "hint", "cue", "repetition"]);
export type Support = z.infer<typeof Support>;

// One event per usage: what the learner tried, with what help, and how it went.
export const ObservationFinding = z.object({
  // Absent when the intent is clear but the right English could not be settled.
  usageKey: z.string().optional(),
  intent: z.string().optional(),
  scene: z.string().optional(),
  outcome: Outcome,
  support: Support,
  // Index of the earlier observation in this result that this one says again.
  retryOf: z.number().int().nonnegative().optional(),
  sources: z.array(Source).min(1),
});
export type ObservationFinding = z.infer<typeof ObservationFinding>;

export const AnalysisResult = z.object({
  usages: z.array(UsageFinding).default([]),
  knowledge: z.array(KnowledgeFinding),
  observations: z.array(ObservationFinding).default([]),
  held: z.array(HeldCandidate).optional(),
});
// What an analyzer may return; parsing fills the defaults.
export type AnalysisResult = z.input<typeof AnalysisResult>;

export type KnownItem = {
  id: string;
  kind: z.infer<typeof KnowledgeKind>;
  headword: string;
  meaning: string;
  examples: string[];
  corrections: z.infer<typeof Correction>[];
  usages: { id: string; pattern: string; meaning: string }[];
};

export type PastObservation = {
  usageId: string | null;
  date: string;
  section: "chat" | "practice" | null;
  outcome: Outcome;
  support: Support;
  retryOfId: string | null;
  intent: string | null;
  scene: string | null;
  sources: { excerpt: string }[];
};

export type PreviousSession = { date: string; notes: string[] };

// Read-only view of past learning handed to the analyzer; the Host decides what it can reach.
export interface LearningLookup {
  searchKnowledge(query: string): KnownItem[];
  getKnowledge(id: string): KnownItem | null;
  getLearningHistory(usageId: string): PastObservation[];
  getRecentMistakes(): PastObservation[];
  getPreviousSessions(): PreviousSession[];
}

export interface LearningAnalyzer {
  analyze(input: AnalysisInput, lookup: LearningLookup): Promise<AnalysisResult>;
}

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

export const AnalysisResult = z.object({
  knowledge: z.array(KnowledgeFinding),
  held: z.array(HeldCandidate).optional(),
});
export type AnalysisResult = z.infer<typeof AnalysisResult>;

export type KnownItem = {
  id: string;
  kind: z.infer<typeof KnowledgeKind>;
  headword: string;
  meaning: string;
  examples: string[];
  corrections: z.infer<typeof Correction>[];
};

export type PreviousSession = { date: string; notes: string[] };

// Read-only view of past learning handed to the analyzer; the Host decides what it can reach.
export interface LearningLookup {
  searchKnowledge(query: string): KnownItem[];
  getKnowledge(id: string): KnownItem | null;
  // shortcut: always empty until Learning Observations exist; give these their real type then.
  getLearningHistory(usageId: string): unknown[];
  getRecentMistakes(): unknown[];
  getPreviousSessions(): PreviousSession[];
}

export interface LearningAnalyzer {
  analyze(input: AnalysisInput, lookup: LearningLookup): Promise<AnalysisResult>;
}

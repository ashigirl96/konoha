import { z } from "zod";

export const KnowledgeKind = z.enum(["word", "phrase", "example", "distinction"]);
export type KnowledgeKind = z.infer<typeof KnowledgeKind>;

export const Correction = z.object({
  original: z.string(),
  corrected: z.string(),
  reason: z.string(),
});
export type Correction = z.infer<typeof Correction>;

// A note block or an utterance as it read when it was analyzed; a note block may have changed since.
export const KnowledgeSource = z.union([
  z.object({ date: z.iso.date(), blockId: z.string(), excerpt: z.string() }),
  z.object({
    date: z.iso.date(),
    sessionId: z.string(),
    utteranceId: z.string(),
    excerpt: z.string(),
  }),
]);
export type KnowledgeSource = z.infer<typeof KnowledgeSource>;

export const KnowledgeItem = z.object({
  id: z.string(),
  kind: KnowledgeKind,
  headword: z.string(),
  meaning: z.string(),
  examples: z.array(z.string()),
  corrections: z.array(Correction),
  sources: z.array(KnowledgeSource),
});
export type KnowledgeItem = z.infer<typeof KnowledgeItem>;

export type NewKnowledge = Omit<KnowledgeItem, "id" | "corrections"> & {
  existingItemId?: string;
  correction?: Correction;
};

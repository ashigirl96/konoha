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
    // Set when this evidence is the learner's bookmark on the utterance.
    bookmarkId: z.string().optional(),
    excerpt: z.string(),
  }),
]);
export type KnowledgeSource = z.infer<typeof KnowledgeSource>;

// One sense of an expression; several items can practice the same usage.
export const Usage = z.object({ id: z.string(), pattern: z.string(), meaning: z.string() });
export type Usage = z.infer<typeof Usage>;

// The items whose link moved from one usage to another, and which of them had the other already.
export type ItemMove = { itemIds: string[]; hadInto: string[] };

export const EditableField = z.enum(["kind", "meaning", "corrections"]);
export type EditableField = z.infer<typeof EditableField>;

// The learner's own version of some fields; each one given is then kept from analysis.
export const KnowledgeEdit = z
  .object({
    kind: KnowledgeKind,
    meaning: z.string().trim().min(1),
    corrections: z.array(Correction),
  })
  .partial()
  .strict();
export type KnowledgeEdit = z.infer<typeof KnowledgeEdit>;

export const KnowledgeItem = z.object({
  id: z.string(),
  kind: KnowledgeKind,
  headword: z.string(),
  meaning: z.string(),
  examples: z.array(z.string()),
  corrections: z.array(Correction),
  sources: z.array(KnowledgeSource),
  usages: z.array(Usage),
  editedFields: z.array(EditableField),
});
export type KnowledgeItem = z.infer<typeof KnowledgeItem>;

export type NewKnowledge = Omit<KnowledgeItem, "id" | "corrections" | "usages" | "editedFields"> & {
  usageIds: string[];
  existingItemId?: string;
  correction?: Correction;
};

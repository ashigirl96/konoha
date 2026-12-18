import { z } from "zod";

export const NoteBlock = z.object({ id: z.string(), text: z.string() });
export type NoteBlock = z.infer<typeof NoteBlock>;

export const DailyNote = z.object({
  date: z.iso.date(),
  blocks: z.array(NoteBlock),
  version: z.number().int().nonnegative(),
});
export type DailyNote = z.infer<typeof DailyNote>;

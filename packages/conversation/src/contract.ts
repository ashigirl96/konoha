import { z } from "zod";

export const TranscriptDelta = z.object({
  type: z.enum(["session.input_transcript.delta", "session.output_transcript.delta"]),
  event_id: z.string().min(1),
  delta: z.string(),
  start_ms: z.number(),
  end_ms: z.number(),
});
export type TranscriptDelta = z.infer<typeof TranscriptDelta>;

export const Utterance = z.object({
  id: z.string(),
  connectionId: z.string(),
  speaker: z.enum(["learner", "partner"]),
  startMs: z.number(),
  endMs: z.number(),
  text: z.string(),
  fragmentEventIds: z.array(z.string()),
  possiblyIncomplete: z.boolean(),
});
export type Utterance = z.infer<typeof Utterance>;

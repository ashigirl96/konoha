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

// The only data-channel events the WebView forwards to the Host.
export const RecordedEvent = z.discriminatedUnion("type", [
  TranscriptDelta,
  z.object({ type: z.literal("session.closed") }),
]);
export type RecordedEvent = z.infer<typeof RecordedEvent>;

export const LiveConnection = z.object({
  id: z.string(),
  connectedAt: z.iso.datetime(),
  state: z.enum(["live", "closed", "gapPossible"]),
});
export type LiveConnection = z.infer<typeof LiveConnection>;

// Built-in voices of `gpt-live-1.1` (openai@7.77.0 `MediaSessionConfig` voice union); marin is the API default.
export const liveVoices = [
  "alloy",
  "ash",
  "ballad",
  "beacon",
  "bossa",
  "cedar",
  "cinder",
  "coral",
  "delta",
  "echo",
  "gleam",
  "marin",
  "meridian",
  "quartz",
  "ripple",
  "sage",
  "shida",
  "shimmer",
  "stone",
  "tempo",
  "verse",
  "vesper",
  "willow",
] as const;

// Every field has a default so settings saved by an older version still parse.
export const ConversationSettings = z.object({
  explanation: z.enum(["japaneseOnRequest", "englishOnly"]).default("japaneseOnRequest"),
  speed: z.enum(["slow", "slightlySlow", "natural"]).default("slightlySlow"),
  voice: z.enum(liveVoices).default("marin"),
  correction: z.enum(["onRequest", "brief"]).default("onRequest"),
  responseWait: z.enum(["long", "normal"]).default("long"),
  customInstructions: z.string().max(2000).default(""),
});
export type ConversationSettings = z.infer<typeof ConversationSettings>;

export const ConversationView = z.object({
  id: z.string(),
  settings: ConversationSettings,
  connections: z.array(LiveConnection),
  utterances: z.array(Utterance),
});
export type ConversationView = z.infer<typeof ConversationView>;

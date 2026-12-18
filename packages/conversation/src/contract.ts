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

export const Section = z.enum(["chat", "practice"]);
export type Section = z.infer<typeof Section>;

// Appended on a switch, since GPT-Live's instructions cannot be replaced mid-session.
export const switchInstructions = {
  practice: (plan: string) =>
    `The learner pressed 「練習に移る」. Switch to practice now, following the learner's plan below.\n${plan}`,
  chat: "The learner pressed 「雑談に戻る」. Stop practicing and go back to free conversation. Do not bring up the practice targets.",
};

// The data-channel events the WebView forwards to the Host, plus the shortcut, which rides the same
// ordered queue so it reaches the Host after the fragment it marks. A section starts where GPT-Live
// acknowledged the instructions that switched it (event_id and start_ms of that acknowledgement).
export const RecordedEvent = z.discriminatedUnion("type", [
  TranscriptDelta,
  z.object({ type: z.literal("session.closed") }),
  z.object({ type: z.literal("bookmark.shortcut"), id: z.string().min(1), event_id: z.string() }),
  z.object({
    type: z.literal("section.started"),
    event_id: z.string().min(1),
    section: Section,
    start_ms: z.number(),
  }),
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

// shortcut: only the exact phrase (punctuation aside) counts; widen it once real transcripts show variants.
const bookmarkCommand = /^今の表現を?覚えておきたい(です)?$/;

// The learner's spoken request to bookmark the utterance before it; not itself something to learn.
export const isBookmarkCommand = (u: Pick<Utterance, "speaker" | "text">) =>
  u.speaker === "learner" && bookmarkCommand.test(u.text.replace(/[\s、。，．,.!！?？]/g, ""));

export const BookmarkMethod = z.enum(["shortcut", "voice", "star"]);
export type BookmarkMethod = z.infer<typeof BookmarkMethod>;

// Every way the learner marked one utterance, merged into one.
export const Bookmark = z.object({
  id: z.string(),
  utteranceId: z.string(),
  methods: z.array(BookmarkMethod),
  createdAt: z.iso.datetime(),
});
export type Bookmark = z.infer<typeof Bookmark>;

export const ConversationView = z.object({
  id: z.string(),
  settings: ConversationSettings,
  connections: z.array(LiveConnection),
  // Each connection starts in chat.
  utterances: z.array(Utterance.extend({ section: Section })),
  bookmarks: z.array(Bookmark),
});
export type ConversationView = z.infer<typeof ConversationView>;

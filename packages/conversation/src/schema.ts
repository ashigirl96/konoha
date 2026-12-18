import { integer, primaryKey, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";

export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  studySessionId: text("study_session_id").notNull().unique(),
  createdAt: text("created_at").notNull(),
  // Settings fixed at the first connection; null on rows made before settings existed, which used the defaults.
  settings: text("settings", { mode: "json" }),
});

export const liveConnections = sqliteTable("live_connections", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id")
    .notNull()
    .references(() => conversations.id),
  liveSessionId: text("live_session_id").notNull(),
  connectedAt: text("connected_at").notNull(),
  closedConfirmedAt: text("closed_confirmed_at"),
  endedAt: text("ended_at"),
});

export const transcriptFragments = sqliteTable(
  "transcript_fragments",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => liveConnections.id),
    eventId: text("event_id").notNull(),
    type: text("type", {
      enum: ["session.input_transcript.delta", "session.output_transcript.delta"],
    }).notNull(),
    delta: text("delta").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
  },
  (t) => [unique().on(t.connectionId, t.eventId)],
);

// One row: the settings the next conversation will use.
export const conversationSettings = sqliteTable("conversation_settings", {
  id: integer("id").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
});

// Marks a fragment, not an utterance: utterances are reassembled on every read and their bounds can move.
export const bookmarks = sqliteTable("bookmarks", {
  id: text("id").primaryKey(),
  connectionId: text("connection_id")
    .notNull()
    .references(() => liveConnections.id),
  eventId: text("event_id").notNull(),
  method: text("method", { enum: ["shortcut", "voice", "star"] }).notNull(),
  createdAt: text("created_at").notNull(),
  // Kept after removal so a voice command seen again on the next record does not bring it back.
  removedAt: text("removed_at"),
});

// Where GPT-Live acknowledged a switch between chat and practice, in ms from its session's start.
export const sectionStarts = sqliteTable(
  "section_starts",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => liveConnections.id),
    eventId: text("event_id").notNull(),
    section: text("section", { enum: ["chat", "practice"] }).notNull(),
    startMs: integer("start_ms").notNull(),
  },
  (t) => [primaryKey({ columns: [t.connectionId, t.eventId] })],
);

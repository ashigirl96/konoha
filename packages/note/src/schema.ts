import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { NoteBlock } from "./contract";

export const dailyNotes = sqliteTable("daily_notes", {
  date: text("date").primaryKey(),
  blocks: text("blocks", { mode: "json" }).$type<NoteBlock[]>().notNull(),
  version: integer("version").notNull(),
});

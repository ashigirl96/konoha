import { fileURLToPath } from "node:url";

import type { DailyNote } from "@kotoha/note/contract";
import type { NoteService } from "@kotoha/note/server";
import { desc, eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import type { StudySession } from "./contract";
import { studySessions } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/study", import.meta.url));

export class StudyService {
  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly note: NoteService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  start(): StudySession {
    const at = this.now();
    const session = { id: crypto.randomUUID(), date: localDate(at), startedAt: at.toISOString() };
    this.db.insert(studySessions).values(session).run();
    return session;
  }

  // The note page follows the session's date, so crossing midnight mid-study keeps the same page.
  openNote(sessionId: string): DailyNote {
    return this.note.get(this.session(sessionId).date);
  }

  saveNote(sessionId: string, text: string): DailyNote {
    return this.note.save(this.session(sessionId).date, text);
  }

  getHistory(): StudySession[] {
    return this.db.select().from(studySessions).orderBy(desc(studySessions.startedAt)).all();
  }

  private session(id: string): StudySession {
    const session = this.db.select().from(studySessions).where(eq(studySessions.id, id)).get();
    if (!session) throw new Error(`Unknown Study Session: ${id}`);
    return session;
  }
}

function localDate(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

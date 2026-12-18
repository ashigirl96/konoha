import { fileURLToPath } from "node:url";

import { desc } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import type { StudySession } from "./contract";
import { studySessions } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/study", import.meta.url));

export class StudyService {
  constructor(
    private readonly db: BunSQLiteDatabase,
    private readonly now: () => Date = () => new Date(),
  ) {}

  start(): StudySession {
    const at = this.now();
    const session = { id: crypto.randomUUID(), date: localDate(at), startedAt: at.toISOString() };
    this.db.insert(studySessions).values(session).run();
    return session;
  }

  getHistory(): StudySession[] {
    return this.db.select().from(studySessions).orderBy(desc(studySessions.startedAt)).all();
  }
}

function localDate(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

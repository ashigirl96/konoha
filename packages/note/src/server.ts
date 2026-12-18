import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import type { DailyNote, NoteBlock } from "./contract";
import { dailyNotes } from "./schema";

export const migrationsFolder = fileURLToPath(new URL("../migrations/note", import.meta.url));

export class NoteService {
  constructor(private readonly db: BunSQLiteDatabase) {}

  get(date: string): DailyNote {
    return this.read(this.db, date);
  }

  save(date: string, text: string): DailyNote {
    return this.db.transaction((tx) => {
      const current = this.read(tx, date);
      if (current.blocks.map((b) => b.text).join("\n") === text) return current;
      const note = { date, blocks: reconcile(current.blocks, text), version: current.version + 1 };
      tx.insert(dailyNotes)
        .values(note)
        .onConflictDoUpdate({ target: dailyNotes.date, set: note })
        .run();
      return note;
    });
  }

  // Runs inside the caller's transaction; without blockIds the whole page goes. The version still
  // moves on, so a page written again afterwards is never taken for one already analyzed.
  removeBlocks(tx: BunSQLiteDatabase, date: string, blockIds?: Set<string>) {
    const current = this.read(tx, date);
    const blocks = blockIds ? current.blocks.filter((b) => !blockIds.has(b.id)) : [];
    if (blocks.length === current.blocks.length) return;
    tx.update(dailyNotes)
      .set({ blocks, version: current.version + 1 })
      .where(eq(dailyNotes.date, date))
      .run();
  }

  // Blocks on any page that read the same as one of the sentences.
  blocksWithSameText(same: (text: string) => boolean) {
    return this.db
      .select()
      .from(dailyNotes)
      .orderBy(dailyNotes.date)
      .all()
      .flatMap(({ date, blocks }) =>
        blocks.filter((b) => same(b.text)).map((b) => ({ date, blockId: b.id, text: b.text })),
      );
  }

  private read(db: BunSQLiteDatabase, date: string): DailyNote {
    const row = db.select().from(dailyNotes).where(eq(dailyNotes.date, date)).get();
    return row ?? { date, blocks: [], version: 0 };
  }
}

// Lines that are unchanged at the start and end keep their blocks; the edited middle reuses the
// old IDs in order, so typing in or splitting a paragraph keeps its ID.
function reconcile(old: NoteBlock[], text: string): NoteBlock[] {
  const lines = text.split("\n");
  let head = 0;
  while (head < old.length && head < lines.length && old[head]!.text === lines[head]) head++;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < lines.length - head &&
    old[old.length - 1 - tail]!.text === lines[lines.length - 1 - tail]
  )
    tail++;
  const middleIds = old.slice(head, old.length - tail).map((b) => b.id);
  return lines.map((line, i) => {
    if (i < head) return old[i]!;
    if (i >= lines.length - tail) return old[old.length - (lines.length - i)]!;
    return { id: middleIds[i - head] ?? crypto.randomUUID(), text: line };
  });
}

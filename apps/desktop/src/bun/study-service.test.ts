import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootstrap } from "./bootstrap";

// Local date must differ from the UTC date at the instant used below.
process.env.TZ = "Asia/Tokyo";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a started Study Session is dated by the local calendar and survives a restart", () => {
  const dbPath = join(dir, "kotoha.sqlite");
  const justAfterMidnightInTokyo = new Date("2026-12-18T15:30:00Z");

  const first = bootstrap(dbPath, { now: () => justAfterMidnightInTokyo });
  const started = first.study.start();
  first.close();

  const second = bootstrap(dbPath);
  const history = second.study.getHistory();
  second.close();

  expect(started.date).toBe("2026-12-19");
  expect(history).toEqual([started]);
});

test("a Daily Note keeps Japanese, English and pasted multi-line text across a restart", () => {
  const dbPath = join(dir, "kotoha.sqlite");
  const text =
    "ask のあとに to って言っちゃった。\nI asked him to help me.\n\n  pasted line one\npasted line two";

  const first = bootstrap(dbPath);
  const session = first.study.start();
  first.study.saveNote(session.id, text);
  first.close();

  const second = bootstrap(dbPath);
  const reopened = second.study.openNote(session.id);
  second.close();

  expect(reopened.date).toBe(session.date);
  expect(reopened.blocks.map((b) => b.text).join("\n")).toBe(text);
});

test("each paragraph keeps its block ID while the note is edited", () => {
  const app = bootstrap(join(dir, "kotoha.sqlite"));
  const session = app.study.start();
  const ids = (text: string) => app.study.saveNote(session.id, text).blocks.map((b) => b.id);

  const [ask, inTheEnd, question] = ids("ask him to\nin the end\nなぜ?");
  const typed = ids("ask him to help\nin the end\nなぜ?");
  const splitByEnter = ids("ask him to help\nin the end\nat the end\nなぜ?");
  const pastedAbove = ids("pasted 1\npasted 2\nask him to help\nin the end\nat the end\nなぜ?");
  const removed = ids("pasted 1\npasted 2\nask him to help\nat the end\nなぜ?");
  app.close();

  expect(typed).toEqual([ask, inTheEnd, question]);
  expect(splitByEnter).toEqual([ask, inTheEnd, expect.any(String), question]);
  const atTheEnd = splitByEnter[2];
  expect(pastedAbove.slice(2)).toEqual([ask, inTheEnd, atTheEnd, question]);
  expect(removed.slice(2)).toEqual([ask, atTheEnd, question]);
  expect(new Set(pastedAbove).size).toBe(6);
});

test("every save that changes the note advances its version", () => {
  const app = bootstrap(join(dir, "kotoha.sqlite"));
  const session = app.study.start();
  const versions = [
    app.study.openNote(session.id).version,
    app.study.saveNote(session.id, "a").version,
    app.study.saveNote(session.id, "a\nb").version,
    app.study.saveNote(session.id, "a\nb").version,
    app.study.openNote(session.id).version,
  ];
  app.close();

  expect(versions).toEqual([0, 1, 2, 2, 2]);
});

test("morning and evening sessions share one note, and crossing midnight keeps the open page", () => {
  let now = new Date("2026-12-18T00:00:00Z"); // 09:00 in Tokyo
  const app = bootstrap(join(dir, "kotoha.sqlite"), { now: () => now });
  const morning = app.study.start();
  app.study.saveNote(morning.id, "morning");
  now = new Date("2026-12-18T14:50:00Z"); // 23:50 in Tokyo
  const evening = app.study.start();
  const appended = app.study.saveNote(evening.id, "morning\nevening");
  now = new Date("2026-12-18T15:10:00Z"); // 00:10 the next day in Tokyo
  const afterMidnight = app.study.saveNote(evening.id, "morning\nevening\nafter midnight");
  const nextDay = app.study.openNote(app.study.start().id);
  app.close();

  expect(appended.date).toBe("2026-12-18");
  expect(afterMidnight.date).toBe("2026-12-18");
  expect(afterMidnight.blocks.map((b) => b.text)).toEqual(["morning", "evening", "after midnight"]);
  expect(nextDay).toEqual({ date: "2026-12-19", blocks: [], version: 0 });
});

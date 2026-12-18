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

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AnalysisInput, AnalysisResult, LearningAnalyzer } from "@kotoha/analysis/contract";

import { bootstrap } from "./bootstrap";

process.env.TZ = "Asia/Tokyo";

let dir: string;
let dbPath: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
  dbPath = join(dir, "kotoha.sqlite");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const askFor = (input: AnalysisInput): AnalysisResult => ({
  observations: input.noteBlocks.map((b) => ({
    outcome: "mistaken" as const,
    support: "none" as const,
    sources: [{ type: "note" as const, blockId: b.id }],
  })),
  knowledge: input.noteBlocks.map((b) => ({
    kind: "phrase" as const,
    headword: b.text,
    meaning: "人に何かを頼む",
    examples: [],
    sources: [{ type: "note" as const, blockId: b.id }],
  })),
});

// Holds every analysis until the test releases it, so a run can be caught mid-flight.
class GatedAnalyzer implements LearningAnalyzer {
  readonly inputs: AnalysisInput[] = [];
  private release!: () => void;
  private readonly gate = new Promise<void>((resolve) => (this.release = resolve));
  private calledResolve!: () => void;
  readonly called = new Promise<void>((resolve) => (this.calledResolve = resolve));
  async analyze(input: AnalysisInput) {
    this.inputs.push(input);
    this.calledResolve();
    await this.gate;
    return askFor(input);
  }
  open() {
    this.release();
  }
}

class FixedAnalyzer implements LearningAnalyzer {
  readonly inputs: AnalysisInput[] = [];
  analyze(input: AnalysisInput) {
    this.inputs.push(input);
    return Promise.resolve(askFor(input));
  }
}

const texts = (inputs: AnalysisInput[]) => inputs.map((i) => i.noteBlocks.map((b) => b.text));

test("a run left running when the app quit is interrupted on restart and retried from its saved input", async () => {
  const stuck = new GatedAnalyzer();
  const before = bootstrap(dbPath, { analyzer: stuck });
  const session = before.study.start();
  before.study.saveNote(session.id, "I asked my neighbor for help.");
  const run = before.study.finish(session.id)!;
  await stuck.called;
  before.close();

  const analyzer = new FixedAnalyzer();
  const after = bootstrap(dbPath, { analyzer });
  const interrupted = after.study.getAnalysisRun(run.id);
  after.study.saveNote(session.id, "I asked my neighbor for help.\nwritten after the restart");
  const retried = after.study.retry(run.id);
  await after.study.idle();
  const finished = after.study.getAnalysisRun(retried.id);
  after.close();

  expect(interrupted.status).toBe("interrupted");
  expect(retried.id).not.toBe(run.id);
  expect(texts(analyzer.inputs)).toEqual([["I asked my neighbor for help."]]);
  expect(finished.status).toBe("succeeded");
});

test("an old run that completes after its retry succeeded saves nothing", async () => {
  const slow = new GatedAnalyzer();
  const before = bootstrap(dbPath, { analyzer: slow });
  const session = before.study.start();
  before.study.saveNote(session.id, "I asked my neighbor for help.");
  const old = before.study.finish(session.id)!;
  await slow.called;

  const after = bootstrap(dbPath, { analyzer: new FixedAnalyzer() });
  const retried = after.study.retry(old.id);
  await after.study.idle();
  slow.open();
  await before.study.idle();
  const runs = [after.study.getAnalysisRun(old.id), after.study.getAnalysisRun(retried.id)];
  const library = after.knowledge.search({});
  before.close();
  after.close();

  expect(runs.map((r) => r.status)).toEqual(["interrupted", "succeeded"]);
  expect(library.map((item) => [item.headword, item.sources.length])).toEqual([
    ["I asked my neighbor for help.", 1],
  ]);
});

test("pressing finish repeatedly analyzes once, and a memo written meanwhile waits for the next finish", async () => {
  const analyzer = new GatedAnalyzer();
  const app = bootstrap(dbPath, { analyzer });
  const session = app.study.start();
  app.study.saveNote(session.id, "ask him to");
  const presses = [app.study.finish(session.id), app.study.finish(session.id)];
  await analyzer.called;
  const again = app.study.finish(session.id);
  app.study.saveNote(session.id, "ask him to\nin the end");
  const next = app.study.finish(session.id);
  analyzer.open();
  await app.study.idle();
  app.close();

  expect(new Set([...presses, again].map((r) => r!.id)).size).toBe(1);
  expect(next!.id).not.toBe(again!.id);
  expect(texts(analyzer.inputs)).toEqual([["ask him to"], ["in the end"]]);
});

test("a failed save of the learning observations keeps no knowledge either, and retrying saves each once", async () => {
  const analyzer = new FixedAnalyzer();
  const app = bootstrap(dbPath, { analyzer });
  const session = app.study.start();
  app.study.saveNote(session.id, "I asked my neighbor for help.");
  // A second connection, so the failure comes from the database and not from a seam in the app.
  const sqlite = new Database(dbPath);
  sqlite.run(`CREATE TRIGGER fail_observation BEFORE INSERT ON learning_observations
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  const run = app.study.finish(session.id)!;
  await app.study.idle();
  const failed = app.study.getAnalysisRun(run.id);
  const libraryAfterFailure = app.knowledge.search({});

  sqlite.run("DROP TRIGGER fail_observation");
  sqlite.close();
  const retries = [app.study.retry(run.id), app.study.retry(run.id)];
  await app.study.idle();
  const retried = app.study.getAnalysisRun(retries[0]!.id);
  const library = app.knowledge.search({});
  const day = { since: session.date, until: session.date };
  const stumbles = app.learner.recentMistakes(day).map((o) => o.sources.map((s) => s.excerpt));
  app.close();

  expect(failed.status).toBe("failed");
  expect(failed.error).toContain("disk full");
  expect(libraryAfterFailure).toEqual([]);
  expect(retries[1]!.id).toBe(retries[0]!.id);
  expect(analyzer.inputs).toHaveLength(2);
  expect(retried.summary).toEqual({
    hintRetries: 0,
    noEnglish: 0,
    newItems: 1,
    reappearedItems: 0,
    corrections: 0,
  });
  expect(library.map((item) => [item.headword, item.sources.length])).toEqual([
    ["I asked my neighbor for help.", 1],
  ]);
  expect(stumbles).toEqual([["I asked my neighbor for help."]]);
});

test("the history shows when each session ended and how its latest analysis went", async () => {
  let now = new Date("2026-12-18T01:00:00Z");
  const app = bootstrap(dbPath, { analyzer: new FixedAnalyzer(), now: () => now });
  const finished = app.study.start();
  app.study.saveNote(finished.id, "ask him to");
  now = new Date("2026-12-18T01:30:00Z");
  const run = app.study.finish(finished.id)!;
  await app.study.idle();
  const ongoing = app.study.start();
  const history = app.study.getHistory();
  app.close();

  expect(history.map((s) => [s.id, s.endedAt, s.analysisRun?.status ?? null])).toEqual([
    [ongoing.id, null, null],
    [finished.id, "2026-12-18T01:30:00.000Z", "succeeded"],
  ]);
  expect(history[1]!.analysisRun!.id).toBe(run.id);
});

test("after a restart, runs queued behind the interrupted one never start and each retry analyzes its own blocks once", async () => {
  const stuck = new GatedAnalyzer();
  const before = bootstrap(dbPath, { analyzer: stuck });
  const session = before.study.start();
  before.study.saveNote(session.id, "ask him to");
  const first = before.study.finish(session.id)!;
  await stuck.called;
  before.study.saveNote(session.id, "ask him to\nin the end");
  const queued = before.study.finish(session.id)!;

  const analyzer = new FixedAnalyzer();
  const after = bootstrap(dbPath, { analyzer });
  after.study.retry(queued.id);
  after.study.retry(first.id);
  await after.study.idle();
  stuck.open();
  await before.study.idle();
  const library = after.knowledge.search({});
  before.close();
  after.close();

  expect(texts(stuck.inputs)).toEqual([["ask him to"]]);
  expect(texts(analyzer.inputs)).toEqual([["in the end"], ["ask him to"]]);
  expect(library.map((item) => [item.headword, item.sources.length])).toEqual([
    ["ask him to", 1],
    ["in the end", 1],
  ]);
});

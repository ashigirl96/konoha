import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  AnalysisInput,
  AnalysisResult,
  LearningAnalyzer,
  LearningLookup,
} from "@kotoha/analysis/contract";

import { bootstrap } from "./bootstrap";

process.env.TZ = "Asia/Tokyo";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const noon = (date: string) => new Date(`${date}T03:00:00Z`);

class LookingAnalyzer implements LearningAnalyzer {
  constructor(
    private readonly look: (input: AnalysisInput, lookup: LearningLookup) => AnalysisResult,
  ) {}
  analyze(input: AnalysisInput, lookup: LearningLookup) {
    return Promise.resolve(this.look(input, lookup));
  }
}

test("the analyzer sees earlier study days of the last 30 days, newest first, with note excerpts", async () => {
  let now = noon("2026-11-10");
  let seen: unknown;
  const analyzer = new LookingAnalyzer((_, lookup) => {
    seen = lookup.getPreviousSessions();
    return { knowledge: [] };
  });
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer, now: () => now });
  const studyOn = (date: string, text: string) => {
    now = noon(date);
    const session = app.study.start();
    app.study.saveNote(session.id, text);
    return session;
  };
  studyOn("2026-11-10", "too long ago");
  studyOn("2026-12-01", "in the end\n\n" + "x".repeat(300));
  studyOn("2026-12-16", "kind of");
  studyOn("2026-12-16", "kind of\nwhat kind of");
  studyOn("2026-12-18", "earlier today");
  const today = studyOn("2026-12-18", "earlier today\nShe asked me for advice.");
  app.study.finish(today.id);
  await app.study.idle();
  app.close();

  expect(seen).toEqual([
    { date: "2026-12-16", notes: ["kind of", "what kind of"] },
    { date: "2026-12-01", notes: ["in the end", "x".repeat(200)] },
  ]);
});

test("the analyzer finds library items by headword and reads one in full", async () => {
  let now = noon("2026-12-16");
  let found: unknown;
  let result = (input: AnalysisInput, lookup: LearningLookup): AnalysisResult => {
    found = {
      search: lookup.searchKnowledge("KIND"),
      missing: lookup.getKnowledge("no-such-id"),
      history: lookup.getLearningHistory("any-usage"),
      mistakes: lookup.getRecentMistakes(),
    };
    return {
      knowledge: [
        {
          kind: "phrase",
          headword: "kind of",
          meaning: "ちょっと",
          examples: ["I'm kind of tired."],
          sources: [{ type: "note", blockId: input.noteBlocks[0]!.id }],
        },
      ],
    };
  };
  const app = bootstrap(join(dir, "kotoha.sqlite"), {
    analyzer: new LookingAnalyzer((input, lookup) => result(input, lookup)),
    now: () => now,
  });
  const first = app.study.start();
  app.study.saveNote(first.id, "I'm kind of tired.");
  app.study.finish(first.id);
  await app.study.idle();
  const [item] = app.knowledge.search({});

  now = noon("2026-12-18");
  result = (_, lookup) => {
    found = { search: lookup.searchKnowledge("kind"), get: lookup.getKnowledge(item!.id) };
    return { knowledge: [] };
  };
  const second = app.study.start();
  app.study.saveNote(second.id, "It's kind of cold.");
  app.study.finish(second.id);
  await app.study.idle();
  app.close();

  expect(found).toMatchObject({
    search: [{ id: item!.id, headword: "kind of", meaning: "ちょっと" }],
    get: { headword: "kind of", examples: ["I'm kind of tired."], corrections: [] },
  });
});

test("while Claude is answering, no write transaction is open and notes keep saving", async () => {
  let answer!: (result: AnalysisResult) => void;
  const analyzer: LearningAnalyzer = {
    analyze: () => new Promise((resolve) => (answer = resolve)),
  };
  const dbPath = join(dir, "kotoha.sqlite");
  const app = bootstrap(dbPath, { analyzer });
  const session = app.study.start();
  app.study.saveNote(session.id, "ask him to");
  app.study.finish(session.id);
  await Bun.sleep(0);

  const other = new Database(dbPath);
  other.run("PRAGMA busy_timeout = 0");
  other.run("BEGIN IMMEDIATE");
  other.run("ROLLBACK");
  other.close();
  const saved = app.study.saveNote(session.id, "ask him to\nin the end");
  answer({ knowledge: [] });
  await app.study.idle();
  app.close();

  expect(saved.blocks.map((b) => b.text)).toEqual(["ask him to", "in the end"]);
});

test("an analysis linking to an item that doesn't exist saves nothing", async () => {
  const analyzer = new LookingAnalyzer((input) => ({
    knowledge: [
      {
        kind: "word",
        headword: "distinguish",
        meaning: "区別する",
        examples: [],
        sources: [{ type: "note", blockId: input.noteBlocks[0]!.id }],
      },
      {
        existingItemId: "made-up-item",
        kind: "phrase",
        headword: "kind of",
        meaning: "ちょっと",
        examples: [],
        sources: [{ type: "note", blockId: input.noteBlocks[0]!.id }],
      },
    ],
  }));
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer });
  const session = app.study.start();
  app.study.saveNote(session.id, "distinguish, kind of");
  const run = app.study.finish(session.id)!;
  await app.study.idle();
  const failed = app.study.getAnalysisRun(run.id);
  const library = app.knowledge.search({});
  app.close();

  expect(failed).toMatchObject({
    status: "failed",
    error: expect.stringContaining("made-up-item"),
  });
  expect(library).toEqual([]);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AnalysisInput, AnalysisResult, LearningAnalyzer } from "@kotoha/analysis/contract";

import { bootstrap } from "./bootstrap";

process.env.TZ = "Asia/Tokyo";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

class FixedAnalyzer implements LearningAnalyzer {
  readonly inputs: AnalysisInput[] = [];
  constructor(private readonly result: (input: AnalysisInput) => AnalysisResult) {}
  analyze(input: AnalysisInput) {
    this.inputs.push(input);
    return Promise.resolve(this.result(input));
  }
}

const blockOf = (input: AnalysisInput, text: string) => {
  const block = input.noteBlocks.find((b) => b.text === text);
  if (!block) throw new Error(`no block "${text}" in ${JSON.stringify(input)}`);
  return { type: "note" as const, blockId: block.id };
};

const chapterOneNote = [
  "「区別する」って英語でなんて言うの？ distinguish",
  "I asked to my neighbor for help.",
  "in the end と at the end の違い",
].join("\n");

const chapterOneResult = (input: AnalysisInput): AnalysisResult => ({
  knowledge: [
    {
      kind: "word",
      headword: "distinguish",
      meaning: "区別する、見分ける",
      examples: [],
      sources: [blockOf(input, "「区別する」って英語でなんて言うの？ distinguish")],
    },
    {
      kind: "phrase",
      headword: "ask someone for something",
      meaning: "人に何かを頼む",
      examples: ["I asked my neighbor for help."],
      sources: [blockOf(input, "I asked to my neighbor for help.")],
    },
    {
      kind: "example",
      headword: "I asked my neighbor for help.",
      meaning: "隣の人に助けを求めた",
      examples: [],
      correction: {
        original: "I asked to my neighbor for help.",
        corrected: "I asked my neighbor for help.",
        reason: "頼む相手は ask の直後に置く",
      },
      sources: [blockOf(input, "I asked to my neighbor for help.")],
    },
    {
      kind: "distinction",
      headword: "in the end / at the end (of …)",
      meaning: "in the end は「結局」、at the end (of …) は「〜の最後に」",
      examples: [],
      sources: [blockOf(input, "in the end と at the end の違い")],
    },
  ],
});

test("finishing a memo-only session files four kinds of items that lead back to their note blocks", async () => {
  const analyzer = new FixedAnalyzer(chapterOneResult);
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer });
  const session = app.study.start();
  app.study.saveNote(session.id, chapterOneNote);

  const started = app.study.finish(session.id);
  await app.study.idle();
  const finished = app.study.getAnalysisRun(started!.id);
  const pages = (["word", "phrase", "example", "distinction"] as const).map((kind) =>
    app.knowledge.search({ kind }).map((item) => item.headword),
  );
  const [example] = app.knowledge.search({ kind: "example", query: "NEIGHBOR" });
  const source = example!.sources[0]!;
  const sourceBlock = app.note
    .get(source.date)
    .blocks.find((b) => "blockId" in source && b.id === source.blockId);
  app.close();

  expect(started!.status).toBe("pending");
  expect(finished.status).toBe("succeeded");
  expect(pages).toEqual([
    ["distinguish"],
    ["ask someone for something"],
    ["I asked my neighbor for help."],
    ["in the end / at the end (of …)"],
  ]);
  expect(source.date).toBe(session.date);
  expect(sourceBlock?.text).toBe("I asked to my neighbor for help.");
});

test("a session with nothing written registers nothing", async () => {
  const analyzer = new FixedAnalyzer(chapterOneResult);
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer });
  const untouched = app.study.finish(app.study.start().id);
  const blankOnly = app.study.start();
  app.study.saveNote(blankOnly.id, "\n   \n");
  const blank = app.study.finish(blankOnly.id);
  await app.study.idle();
  const library = app.knowledge.search({});
  app.close();

  expect([untouched, blank]).toEqual([null, null]);
  expect(analyzer.inputs).toEqual([]);
  expect(library).toEqual([]);
});

test("the same word in the same sense gains a source, while another sense becomes its own item", async () => {
  let now = new Date("2026-12-16T01:00:00Z");
  let result = (input: AnalysisInput): AnalysisResult => ({
    knowledge: [
      {
        kind: "phrase",
        headword: "kind of",
        meaning: "ちょっと、なんとなく",
        examples: ["I'm kind of tired."],
        sources: [blockOf(input, "I'm kind of tired.")],
      },
    ],
  });
  const analyzer = new FixedAnalyzer((input) => result(input));
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer, now: () => now });
  const dec16 = app.study.start();
  app.study.saveNote(dec16.id, "I'm kind of tired.");
  app.study.finish(dec16.id);
  await app.study.idle();

  const [existing] = app.knowledge.search({ query: "kind of" });
  now = new Date("2026-12-18T01:00:00Z");
  result = (input) => ({
    knowledge: [
      {
        existingItemId: existing!.id,
        kind: "phrase",
        headword: "kind of",
        meaning: "ちょっと",
        examples: ["It's kind of cold."],
        sources: [blockOf(input, "It's kind of cold.")],
      },
      {
        kind: "phrase",
        headword: "what kind of …",
        meaning: "どんな種類の〜",
        examples: [],
        sources: [blockOf(input, "What kind of music do you like?")],
      },
    ],
  });
  const dec18 = app.study.start();
  app.study.saveNote(dec18.id, "It's kind of cold.\nWhat kind of music do you like?");
  app.study.finish(dec18.id);
  await app.study.idle();
  const phrases = app.knowledge.search({ kind: "phrase", query: "kind of" });
  app.close();

  expect(phrases.map((p) => [p.headword, p.sources.map((s) => [s.date, s.excerpt])])).toEqual([
    ["what kind of …", [["2026-12-18", "What kind of music do you like?"]]],
    [
      "kind of",
      [
        ["2026-12-16", "I'm kind of tired."],
        ["2026-12-18", "It's kind of cold."],
      ],
    ],
  ]);
});

test("a later finish on the same day analyzes only the blocks added or changed since", async () => {
  const analyzer = new FixedAnalyzer(() => ({ knowledge: [] }));
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer });
  const morning = app.study.start();
  app.study.saveNote(morning.id, "ask him to\nin the end");
  app.study.finish(morning.id);
  await app.study.idle();
  const evening = app.study.start();
  app.study.saveNote(evening.id, "ask him to help\nin the end\ndistinguish");
  app.study.finish(evening.id);
  await app.study.idle();
  app.close();

  expect(analyzer.inputs.map((i) => i.noteBlocks.map((b) => b.text))).toEqual([
    ["ask him to", "in the end"],
    ["ask him to help", "distinguish"],
  ]);
});

test("the completion summary counts new and reappearing items and corrections, keeping the original wording", async () => {
  let now = new Date("2026-12-16T01:00:00Z");
  let result = (input: AnalysisInput): AnalysisResult => ({
    knowledge: chapterOneResult(input).knowledge.filter(
      (f) => f.kind === "phrase" || f.kind === "distinction",
    ),
  });
  const analyzer = new FixedAnalyzer((input) => result(input));
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer, now: () => now });
  const dec16 = app.study.start();
  app.study.saveNote(dec16.id, chapterOneNote);
  app.study.finish(dec16.id);
  await app.study.idle();

  const idOf = (kind: "phrase" | "distinction") => app.knowledge.search({ kind })[0]!.id;
  const earlier = { phrase: idOf("phrase"), distinction: idOf("distinction") };
  now = new Date("2026-12-18T01:00:00Z");
  result = (input) => ({
    knowledge: chapterOneResult(input).knowledge.map((f) =>
      f.kind === "phrase" || f.kind === "distinction"
        ? { ...f, existingItemId: earlier[f.kind] }
        : f,
    ),
  });
  const dec18 = app.study.start();
  app.study.saveNote(dec18.id, chapterOneNote);
  const run = app.study.finish(dec18.id)!;
  await app.study.idle();
  const summary = app.study.getAnalysisRun(run.id).summary;
  const [example] = app.knowledge.search({ kind: "example" });
  const note = app.study.openNote(dec18.id);
  app.close();

  expect(summary).toMatchObject({ newItems: 2, reappearedItems: 2, corrections: 1 });
  expect(example!.corrections).toEqual([
    {
      original: "I asked to my neighbor for help.",
      corrected: "I asked my neighbor for help.",
      reason: "頼む相手は ask の直後に置く",
    },
  ]);
  expect(note.blocks.map((b) => b.text).join("\n")).toBe(chapterOneNote);
});

test("an analysis citing a block it was not given fails without saving any of its items", async () => {
  const analyzer = new FixedAnalyzer((input) => ({
    knowledge: [
      ...chapterOneResult(input).knowledge,
      { ...chapterOneResult(input).knowledge[0]!, sources: [{ type: "note", blockId: "made-up" }] },
    ],
  }));
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer });
  const session = app.study.start();
  app.study.saveNote(session.id, chapterOneNote);
  const run = app.study.finish(session.id)!;
  await app.study.idle();
  const failed = app.study.getAnalysisRun(run.id);
  const library = app.knowledge.search({});
  app.close();

  expect(failed.status).toBe("failed");
  expect(failed.error).toContain("made-up");
  expect(library).toEqual([]);
});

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
  const sourceBlock = app.note.get(source.date).blocks.find((b) => b.id === source.blockId);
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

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

class DayAnalyzer implements LearningAnalyzer {
  look: (input: AnalysisInput) => AnalysisResult = () => ({ knowledge: [] });
  analyze(input: AnalysisInput) {
    return Promise.resolve(this.look(input));
  }
}

function open() {
  const analyzer = new DayAnalyzer();
  let now = new Date("2026-12-18T03:00:00Z");
  const app = bootstrap(join(dir, "kotoha.sqlite"), { analyzer, now: () => now });
  // One study day: the learner writes `note` lines, then finishes.
  const day = async (
    date: string,
    note: string[],
    look: (input: AnalysisInput) => AnalysisResult,
  ) => {
    now = new Date(`${date}T03:00:00Z`);
    analyzer.look = look;
    const study = app.study.start();
    app.study.saveNote(study.id, note.join("\n"));
    app.study.finish(study.id);
    await app.study.idle();
  };
  return { app, day };
}

const block = (input: AnalysisInput, text: string) => {
  const b = input.noteBlocks.find((b) => b.text === text);
  if (!b) throw new Error(`no note block "${text}"`);
  return { type: "note" as const, blockId: b.id };
};

const forSomething = { pattern: "ask someone for something", meaning: "人に何かを頼む" };
const toDo = { pattern: "ask someone to do something", meaning: "人に何かをするよう頼む" };
const forHelp = "I asked him for help.";
const toHelp = "I asked him to help.";

const example = (input: AnalysisInput, text: string, usageKey: string) => ({
  kind: "example" as const,
  headword: text,
  meaning: "頼む",
  examples: [],
  usageKeys: [usageKey],
  sources: [block(input, text)],
});
const stumble = (input: AnalysisInput, text: string, usageKey: string) => ({
  usageKey,
  outcome: "mistaken" as const,
  support: "none" as const,
  sources: [block(input, text)],
});

const itemOf = (app: ReturnType<typeof open>["app"], headword: string) =>
  app.knowledge.search({ kind: "example" }).find((i) => i.headword === headword)!;
const observationCount = (app: ReturnType<typeof open>["app"], usageIds: string[]) =>
  usageIds.reduce((n, id) => n + app.learner.history(id).length, 0);

test("analysis merges two usages it finds are one, and the learner can undo it without anything being counted twice", async () => {
  const { app, day } = open();
  await day("2026-12-18", [forHelp, toHelp], (input) => ({
    usages: [
      { key: "for", ...forSomething },
      { key: "to", ...toDo },
    ],
    knowledge: [example(input, forHelp, "for"), example(input, toHelp, "to")],
    observations: [stumble(input, forHelp, "for"), stumble(input, toHelp, "to")],
  }));
  const forId = itemOf(app, forHelp).usages[0]!.id;
  const toId = itemOf(app, toHelp).usages[0]!.id;
  app.study.review(itemOf(app, toHelp).id, "again");

  await day("2026-12-19", ["asked her for advice"], (input) => ({
    usages: [{ key: "ask", existingUsageId: forId, mergeUsageIds: [toId], ...forSomething }],
    knowledge: [],
    observations: [stumble(input, "asked her for advice", "ask")],
  }));

  expect(itemOf(app, toHelp).usages.map((u) => u.id)).toEqual([forId]);
  expect(app.learner.history(forId)).toHaveLength(3);
  expect(app.learner.history(toId)).toHaveLength(0);
  expect(app.learner.state(forId).selfAssessment).toBe("again");
  expect(app.learner.board().map((s) => s.usageId)).toEqual([forId]);
  const [merge] = app.study.usageParts(forId).merges;
  expect(merge?.usage).toEqual({ id: toId, ...toDo });

  app.study.unmergeUsage(merge!.id);

  expect(itemOf(app, toHelp).usages.map((u) => u.id)).toEqual([toId]);
  expect(itemOf(app, forHelp).usages.map((u) => u.id)).toEqual([forId]);
  expect(app.knowledge.search({ kind: "example" })).toHaveLength(2);
  expect(app.learner.history(forId)).toHaveLength(2);
  expect(app.learner.history(toId)).toHaveLength(1);
  expect(app.learner.state(toId).selfAssessment).toBe("again");
  expect(app.learner.state(forId).selfAssessment).toBeNull();
  expect(
    app.learner
      .board()
      .map((s) => s.usageId)
      .toSorted(),
  ).toEqual([forId, toId].toSorted());
  expect(app.study.usageParts(forId).merges).toEqual([]);

  // Undoing it told analysis they differ, so it won't merge them again.
  await day("2026-12-20", ["asked them for time"], (input) => ({
    usages: [{ key: "ask", existingUsageId: forId, mergeUsageIds: [toId], ...forSomething }],
    knowledge: [],
    observations: [stumble(input, "asked them for time", "ask")],
  }));
  expect(app.learner.history(toId)).toHaveLength(1);
  expect(app.study.usageParts(forId).merges).toEqual([]);
  app.close();
});

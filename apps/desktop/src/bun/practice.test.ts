import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AnalysisInput, AnalysisResult, LearningAnalyzer } from "@kotoha/analysis/contract";

import { requestHandlers } from "../rpc";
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

const keychain = new Map<string, string>();
const secrets = {
  get: async ({ name }: { name: string }) => keychain.get(name) ?? null,
  set: async ({ name, value }: { name: string; value: string }) => {
    keychain.set(name, value);
  },
};
let liveSessions = 0;
const createLiveSession = async () => ({ sessionId: `live_${++liveSessions}`, answerSdp: "a" });

function open() {
  const analyzer = new DayAnalyzer();
  let now = new Date("2026-12-18T03:00:00Z");
  const app = bootstrap(join(dir, "kotoha.sqlite"), {
    analyzer,
    secrets,
    createLiveSession,
    now: () => now,
  });
  // One study day: the learner writes `note` lines and says `lines` in chat, then finishes.
  const day = async (
    date: string,
    { note = [], lines = [] }: { note?: string[]; lines?: string[] },
    look: (input: AnalysisInput) => AnalysisResult,
  ) => {
    now = new Date(`${date}T03:00:00Z`);
    analyzer.look = look;
    const study = app.study.start();
    if (note.length > 0) app.study.saveNote(study.id, note.join("\n"));
    if (lines.length > 0) {
      await app.conversation.setApiKey("sk-test");
      const { connectionId } = await app.conversation.connect(study.id, "offer");
      app.conversation.record(connectionId, [
        ...lines.map((delta, i) => ({
          type: "session.input_transcript.delta",
          event_id: `${date}-e${i}`,
          delta,
          start_ms: i * 5000,
          end_ms: i * 5000 + 1000,
        })),
        { type: "session.closed" },
      ]);
      app.conversation.end(connectionId);
    }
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
const said = (input: AnalysisInput, text: string) => {
  const u = input.utterances.find((u) => u.text === text);
  if (!u) throw new Error(`no utterance "${text}"`);
  return { type: "utterance" as const, utteranceId: u.id };
};

// Each word is its own usage, written down as a stumble.
const stumbledOn = (words: string[]) => (input: AnalysisInput) => ({
  usages: words.map((w) => ({ key: w, pattern: w, meaning: `${w} の意味` })),
  knowledge: words.map((w) => ({
    kind: "word" as const,
    headword: w,
    meaning: `${w} の意味`,
    examples: [],
    usageKeys: [w],
    sources: [block(input, w)],
  })),
  observations: words.map((w) => ({
    usageKey: w,
    outcome: "noEnglish" as const,
    support: "none" as const,
    sources: [block(input, w)],
  })),
});

const words = Array.from({ length: 11 }, (_, i) => `word${i + 1}`);

test("practice holds at most 10 usages; the 11th waits in the library as a candidate", async () => {
  const { app, day } = open();

  await day("2026-12-18", { note: words }, stumbledOn(words));

  const board = app.learner.board();
  expect(board.filter((u) => u.status === "practicing")).toHaveLength(10);
  expect(board.filter((u) => u.status === "candidate")).toHaveLength(1);
  expect(app.knowledge.search({ kind: "word" })).toHaveLength(11);
  const shown = requestHandlers(app)["learner.board"]();
  expect(shown.map((e) => e.usage.pattern).toSorted()).toEqual(words.toSorted());
  app.close();
});

test("three example sentences of one usage take a single practice slot", async () => {
  const { app, day } = open();
  const examples = ["I asked him for help.", "She asked me for a pen.", "We asked them for time."];

  await day("2026-12-18", { note: examples }, (input) => ({
    usages: [{ key: "ask", pattern: "ask someone for something", meaning: "人に何かを頼む" }],
    knowledge: examples.map((e) => ({
      kind: "example" as const,
      headword: e,
      meaning: "頼む",
      examples: [],
      usageKeys: ["ask"],
      sources: [block(input, e)],
    })),
    observations: examples.map((e) => ({
      usageKey: "ask",
      outcome: "mistaken" as const,
      support: "none" as const,
      sources: [block(input, e)],
    })),
  }));

  expect(app.knowledge.search({ kind: "example" })).toHaveLength(3);
  expect(app.learner.board().map((u) => u.status)).toEqual(["practicing"]);
  app.close();
});

// The learner says the usage unprompted in chat; `scene` is what they were talking about.
const usedUnprompted =
  (usageId: string, text: string, scene: string) => (input: AnalysisInput) => ({
    usages: [{ key: "u", existingUsageId: usageId, pattern: "p", meaning: "m" }],
    knowledge: [],
    observations: [
      {
        usageKey: "u",
        scene,
        outcome: "used" as const,
        support: "none" as const,
        sources: [said(input, text)],
      },
    ],
  });

test("unprompted use on two days in different scenes masters a usage and frees its slot; a new stumble brings it back without losing the successes", async () => {
  const { app, day } = open();
  await day("2026-12-18", { note: words }, stumbledOn(words));
  const waiting = app.learner.board().find((u) => u.status === "candidate")!.usageId;
  const target = app.learner.board().find((u) => u.status === "practicing")!.usageId;

  await day("2026-12-19", { lines: ["I said it at work."] }, (input) =>
    usedUnprompted(target, "I said it at work.", "仕事の話")(input),
  );
  expect(app.learner.state(target).status).toBe("practicing");
  await day("2026-12-21", { lines: ["I said it on the weekend."] }, (input) =>
    usedUnprompted(target, "I said it on the weekend.", "週末の話")(input),
  );

  expect(app.learner.state(target)).toMatchObject({ status: "mastered", spontaneousUses: 2 });
  expect(app.learner.state(waiting).status).toBe("practicing");

  await day("2026-12-22", { note: ["slipped again"] }, (input) => ({
    usages: [{ key: "u", existingUsageId: target, pattern: "p", meaning: "m" }],
    knowledge: [],
    observations: [
      {
        usageKey: "u",
        outcome: "mistaken",
        support: "none",
        sources: [block(input, "slipped again")],
      },
    ],
  }));

  expect(app.learner.state(target)).toMatchObject({ status: "candidate", spontaneousUses: 2 });
  app.close();
});

test("unprompted use on two days in the same scene is not yet mastery", async () => {
  const { app, day } = open();
  await day("2026-12-18", { note: ["word1"] }, stumbledOn(["word1"]));
  const { usageId } = app.learner.board()[0]!;

  await day("2026-12-19", { lines: ["At work."] }, usedUnprompted(usageId, "At work.", "仕事の話"));
  await day(
    "2026-12-20",
    { lines: ["Work again."] },
    usedUnprompted(usageId, "Work again.", "仕事の話"),
  );

  expect(app.learner.state(usageId).status).toBe("practicing");
  app.close();
});

test("the learner swaps practice at any time, and what they chose survives new history", async () => {
  const { app, day } = open();
  const twelve = [...words, "word12"];
  await day("2026-12-18", { note: twelve }, stumbledOn(twelve));
  const ids = (status: string) =>
    app.learner
      .board()
      .filter((u) => u.status === status)
      .map((u) => u.usageId);
  const [wanted] = ids("candidate") as [string];
  const [dropped, done] = ids("practicing") as [string, string];

  app.learner.setStatus(wanted, "practicing");
  app.learner.setStatus(dropped, "candidate");
  app.learner.setStatus(done, "mastered");

  expect(ids("practicing")).toHaveLength(10);
  expect(ids("practicing")).toContain(wanted);
  expect(app.learner.state(dropped)).toMatchObject({ status: "candidate", byLearner: true });

  // All three stumble again, which would otherwise move them around.
  await day("2026-12-19", { note: ["again"] }, (input) => ({
    usages: [wanted, dropped, done].map((id, i) => ({
      key: `u${i}`,
      existingUsageId: id,
      pattern: "p",
      meaning: "m",
    })),
    knowledge: [],
    observations: [0, 1, 2].map((i) => ({
      usageKey: `u${i}`,
      outcome: "mistaken" as const,
      support: "none" as const,
      sources: [block(input, "again")],
    })),
  }));

  expect([wanted, dropped, done].map((id) => app.learner.state(id).status)).toEqual([
    "practicing",
    "candidate",
    "mastered",
  ]);
  expect(ids("practicing")).toHaveLength(10);

  app.learner.setStatus(done, null);
  expect(app.learner.state(done)).toMatchObject({ status: "candidate", byLearner: false });
  app.close();
});

test("practice already holding ten of the learner's own choices takes no more", async () => {
  const { app, day } = open();
  await day("2026-12-18", { note: words }, stumbledOn(words));
  const board = app.learner.board();
  for (const u of board.filter((u) => u.status === "practicing"))
    app.learner.setStatus(u.usageId, "practicing");

  const waiting = board.find((u) => u.status === "candidate")!.usageId;
  expect(() => app.learner.setStatus(waiting, "practicing")).toThrow("練習中は10件までです");
  app.close();
});

const itemOf = (app: ReturnType<typeof open>["app"], usageId: string) =>
  app.knowledge.search({}).find((i) => i.usages.some((u) => u.id === usageId))!.id;

test("saying it in review is kept as a self-assessment and never counts as use or mastery", async () => {
  const { app, day } = open();
  await day("2026-12-18", { note: ["word1"] }, stumbledOn(["word1"]));
  const { usageId } = app.learner.board()[0]!;

  for (const date of ["2026-12-19", "2026-12-20", "2026-12-21"]) {
    await day(date, {}, () => ({ knowledge: [] }));
    app.study.review(itemOf(app, usageId), "said");
  }

  expect(app.learner.state(usageId)).toMatchObject({
    status: "practicing",
    proficiency: null,
    spontaneousUses: 0,
    selfAssessment: "said",
  });
  app.close();
});

test("open slots go first to what the learner asked to see again and last to what they recently said", async () => {
  const { app, day } = open();
  await day("2026-12-18", { note: words }, stumbledOn(words));
  const oldest = app.learner.board().find((u) => u.status === "candidate")!;
  await day("2026-12-19", { note: ["word12", "word13"] }, stumbledOn(["word12", "word13"]));
  const [said, untouched] = app.learner
    .board()
    .filter((u) => u.status === "candidate" && u.usageId !== oldest.usageId)
    .map(({ usageId }) => ({ usageId }));
  if (!said || !untouched) throw new Error("expected two new candidates");
  app.study.review(itemOf(app, oldest.usageId), "again");
  app.study.review(itemOf(app, said.usageId), "said");

  const practicing = app.learner.board().filter((u) => u.status === "practicing");
  app.learner.setStatus(practicing[0]!.usageId, "candidate");
  app.learner.setStatus(practicing[1]!.usageId, "candidate");

  expect([oldest, untouched, said].map(({ usageId }) => app.learner.state(usageId).status)).toEqual(
    ["practicing", "practicing", "candidate"],
  );
  app.close();
});

test("an item the learner could not say in review becomes a practice candidate", async () => {
  const { app, day } = open();
  await day("2026-12-18", { note: ["distinguish"] }, (input) => ({
    usages: [{ key: "d", pattern: "distinguish", meaning: "区別する" }],
    knowledge: [
      {
        kind: "word",
        headword: "distinguish",
        meaning: "区別する",
        examples: [],
        usageKeys: ["d"],
        sources: [block(input, "distinguish")],
      },
    ],
  }));
  const [item] = app.knowledge.search({});
  expect(app.learner.board()).toEqual([]);

  app.study.review(item!.id, "again");

  expect(app.learner.state(item!.usages[0]!.id).status).toBe("practicing");
  app.close();
});

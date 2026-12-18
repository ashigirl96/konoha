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

class LookingAnalyzer implements LearningAnalyzer {
  constructor(public look: (input: AnalysisInput, lookup: LearningLookup) => AnalysisResult) {}
  analyze(input: AnalysisInput, lookup: LearningLookup) {
    return Promise.resolve(this.look(input, lookup));
  }
}

const noon = (date: string) => new Date(`${date}T03:00:00Z`);

const keychain = new Map<string, string>();
const secrets = {
  get: async ({ name }: { name: string }) => keychain.get(name) ?? null,
  set: async ({ name, value }: { name: string; value: string }) => {
    keychain.set(name, value);
  },
};
let liveSessions = 0;
const createLiveSession = async () => ({ sessionId: `live_${++liveSessions}`, answerSdp: "a" });

function open(analyzer: LearningAnalyzer, now: () => Date) {
  return bootstrap(join(dir, "kotoha.sqlite"), { analyzer, secrets, createLiveSession, now });
}

// One call where the partner and the learner take turns, starting with whoever `lines` starts with.
async function talk(app: ReturnType<typeof open>, studyId: string, lines: [string, string][]) {
  await app.conversation.setApiKey("sk-test");
  const { connectionId } = await app.conversation.connect(studyId, "offer");
  app.conversation.record(connectionId, [
    ...lines.map(([who, delta], i) => ({
      type: who === "me" ? "session.input_transcript.delta" : "session.output_transcript.delta",
      event_id: `e${i}`,
      delta,
      start_ms: i * 5000,
      end_ms: i * 5000 + 1000,
    })),
    { type: "session.closed" },
  ]);
  app.conversation.end(connectionId);
}

const said = (input: AnalysisInput, text: string) => {
  const u = input.utterances.find((u) => u.text === text);
  if (!u) throw new Error(`no utterance "${text}" in ${JSON.stringify(input)}`);
  return { type: "utterance" as const, utteranceId: u.id };
};

const ask = { pattern: "ask someone for something", meaning: "人に何かを頼む" };

test("chapter one: the hint-assisted retry on Dec 18 and the unprompted use on Dec 21 line up in the usage's history", async () => {
  let now = noon("2026-12-18");
  const analyzer = new LookingAnalyzer((input) => ({
    usages: [
      { key: "ask", ...ask },
      { key: "distinguish", pattern: "distinguish", meaning: "区別する" },
    ],
    knowledge: [
      {
        kind: "phrase",
        headword: "ask someone for something",
        meaning: "人に何かを頼む",
        examples: ["I asked my neighbor for help."],
        usageKeys: ["ask"],
        sources: [said(input, "I asked to my neighbor for help.")],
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
        usageKeys: ["ask"],
        sources: [said(input, "I asked to my neighbor for help.")],
      },
      {
        kind: "word",
        headword: "distinguish",
        meaning: "区別する、見分ける",
        examples: [],
        usageKeys: ["distinguish"],
        sources: [said(input, "「区別する」って英語でなんて言うの？")],
      },
    ],
    observations: [
      {
        usageKey: "ask",
        scene: "ソファを一人で運べなかった話",
        outcome: "mistaken",
        support: "guided",
        // The same stumble said aloud and written down is one event with two pieces of evidence.
        sources: [
          said(input, "I asked to my neighbor for help."),
          { type: "note", blockId: input.noteBlocks[0]!.id },
        ],
      },
      {
        usageKey: "ask",
        scene: "ソファを一人で運べなかった話",
        outcome: "used",
        support: "hint",
        retryOf: 0,
        sources: [said(input, "I asked my neighbor for help.")],
      },
      {
        usageKey: "distinguish",
        intent: "区別する",
        outcome: "noEnglish",
        support: "none",
        sources: [said(input, "「区別する」って英語でなんて言うの？")],
      },
    ],
  }));
  const app = open(analyzer, () => now);
  const dec18 = app.study.start();
  await talk(app, dec18.id, [
    ["gpt", "You couldn't move the sofa on your own. What did you do?"],
    ["me", "I asked to my neighbor for help."],
    ["gpt", "Try that again. Do you need to after asked?"],
    ["me", "I asked my neighbor for help."],
    ["me", "「区別する」って英語でなんて言うの？"],
    ["gpt", "You can say distinguish."],
  ]);
  app.study.saveNote(dec18.id, "ask のあとに to って言っちゃった。");
  const firstRun = app.study.finish(dec18.id)!;
  await app.study.idle();
  const summary = app.study.getAnalysisRun(firstRun.id).summary;
  const [phrase] = app.knowledge.search({ kind: "phrase", query: "ask" });
  const [example] = app.knowledge.search({ kind: "example", query: "ask" });
  const usageId = phrase!.usages[0]!.id;
  const afterDec18 = app.learner.state(usageId);

  now = noon("2026-12-21");
  let seen: unknown;
  analyzer.look = (input, lookup) => {
    const [found] = lookup.searchKnowledge("ask someone");
    const id = found!.usages[0]!.id;
    seen = { history: lookup.getLearningHistory(id), mistakes: lookup.getRecentMistakes() };
    return {
      usages: [{ key: "ask", existingUsageId: id, ...ask }],
      knowledge: [],
      observations: [
        {
          usageKey: "ask",
          scene: "仕事の話",
          outcome: "used",
          support: "none",
          sources: [said(input, "My laptop froze, so I asked a coworker for help.")],
        },
      ],
    };
  };
  const dec21 = app.study.start();
  await talk(app, dec21.id, [
    ["gpt", "How did your first day at the new job go?"],
    ["me", "My laptop froze, so I asked a coworker for help."],
  ]);
  app.study.finish(dec21.id);
  await app.study.idle();
  const history = app.learner.history(usageId);
  const afterDec21 = app.learner.state(usageId);
  app.close();

  expect(summary).toMatchObject({ hintRetries: 1, noEnglish: 1 });
  expect(example!.usages.map((u) => u.id)).toEqual([usageId]);
  expect(history.map((o) => [o.date, o.scene, o.label, o.sources.map((s) => s.excerpt)])).toEqual([
    [
      "2026-12-18",
      "ソファを一人で運べなかった話",
      "誤った形で言った",
      ["I asked to my neighbor for help.", "ask のあとに to って言っちゃった。"],
    ],
    [
      "2026-12-18",
      "ソファを一人で運べなかった話",
      "ヒントで言い直せた",
      ["I asked my neighbor for help."],
    ],
    [
      "2026-12-21",
      "仕事の話",
      "自分から使えた",
      ["My laptop froze, so I asked a coworker for help."],
    ],
  ]);
  expect(afterDec18).toMatchObject({ proficiency: "guided", spontaneousUses: 0, stumbles: 1 });
  expect(afterDec21).toMatchObject({
    proficiency: "spontaneous",
    spontaneousUses: 1,
    stumbles: 1,
    lastSpontaneousOn: "2026-12-21",
  });
  expect(seen).toMatchObject({
    history: [{ outcome: "mistaken" }, { outcome: "used", support: "hint" }],
    mistakes: [
      { outcome: "noEnglish", intent: "区別する" },
      { outcome: "mistaken", usageId },
    ],
  });
});

test("one sentence with two usages rates each, while its phrase and example items share one success", async () => {
  const sentence = "In the end, I asked my neighbor for help.";
  const analyzer = new LookingAnalyzer((input) => ({
    usages: [
      { key: "ask", ...ask },
      { key: "in the end", pattern: "in the end", meaning: "結局" },
    ],
    knowledge: [
      {
        kind: "phrase",
        headword: "ask someone for something",
        meaning: "人に何かを頼む",
        examples: [sentence],
        usageKeys: ["ask"],
        sources: [said(input, sentence)],
      },
      {
        kind: "example",
        headword: sentence,
        meaning: "結局、隣の人に助けを求めた",
        examples: [],
        usageKeys: ["ask", "in the end"],
        sources: [said(input, sentence)],
      },
    ],
    observations: [
      { usageKey: "ask", outcome: "used", support: "none", sources: [said(input, sentence)] },
      {
        usageKey: "in the end",
        outcome: "used",
        support: "guided",
        sources: [said(input, sentence)],
      },
    ],
  }));
  const app = open(analyzer, () => noon("2026-12-21"));
  const study = app.study.start();
  await talk(app, study.id, [
    ["gpt", "So what happened in the end?"],
    ["me", sentence],
  ]);
  app.study.finish(study.id);
  await app.study.idle();
  const [example] = app.knowledge.search({ kind: "example" });
  const [phrase] = app.knowledge.search({ kind: "phrase" });
  const states = example!.usages.map((u) => [u.pattern, app.learner.state(u.id)]);
  app.close();

  expect(phrase!.usages.map((u) => u.id)).toEqual([example!.usages[0]!.id]);
  expect(states).toMatchObject([
    ["ask someone for something", { proficiency: "spontaneous", spontaneousUses: 1 }],
    ["in the end", { proficiency: "guided", spontaneousUses: 0 }],
  ]);
});

test.each([
  ["a usage key it never defined", { observations: [{ usageKey: "nope" }] }, "nope"],
  [
    "a usage that doesn't exist",
    { usages: [{ key: "ask", existingUsageId: "gone", ...ask }] },
    "gone",
  ],
  ["a retry of a later observation", { observations: [{ retryOf: 0 }] }, "retries"],
] as const)("an analysis citing %s fails and saves nothing", async (_, wrong, error) => {
  const analyzer = new LookingAnalyzer((input) => {
    const sources = [said(input, "I asked my neighbor for help.")];
    return {
      usages: "usages" in wrong ? [...wrong.usages] : [],
      knowledge: [
        {
          kind: "example",
          headword: "I asked my neighbor for help.",
          meaning: "頼んだ",
          examples: [],
          sources,
        },
      ],
      observations: ("observations" in wrong ? wrong.observations : []).map((o) => ({
        // A stumble, so one saved by mistake would show up among the recent mistakes.
        outcome: "mistaken" as const,
        support: "none" as const,
        sources,
        ...o,
      })),
    };
  });
  const app = open(analyzer, () => noon("2026-12-18"));
  const study = app.study.start();
  await talk(app, study.id, [["me", "I asked my neighbor for help."]]);
  const run = app.study.finish(study.id)!;
  await app.study.idle();
  const failed = app.study.getAnalysisRun(run.id);
  const library = app.knowledge.search({});
  const stumbles = app.learner.recentMistakes({ since: study.date, until: study.date });
  app.close();

  expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining(error) });
  expect([library, stumbles]).toEqual([[], []]);
});

test("the same stumble said, starred and written down keeps three pieces of evidence and counts once", async () => {
  const slip = "I asked to my neighbor for help.";
  const analyzer = new LookingAnalyzer((input) => ({
    usages: [{ key: "ask", ...ask }],
    knowledge: [],
    observations: [
      {
        usageKey: "ask",
        outcome: "mistaken",
        support: "none",
        sources: [said(input, slip), { type: "note", blockId: input.noteBlocks[0]!.id }],
      },
    ],
  }));
  const app = open(analyzer, () => noon("2026-12-18"));
  const study = app.study.start();
  await talk(app, study.id, [
    ["me", slip],
    ["gpt", "Oh, what did you need help with?"],
  ]);
  const starred = app.conversation.get(study.id)!.utterances.find((u) => u.text === slip)!;
  app.conversation.setBookmark(starred.id, true);
  app.study.saveNote(study.id, "ask to って言っちゃった");
  app.study.finish(study.id);
  await app.study.idle();
  const mistakes = app.learner.recentMistakes({ since: study.date, until: study.date });
  const usageId = mistakes[0]!.usageId!;
  const state = app.learner.state(usageId);
  app.close();

  expect(
    mistakes.map((o) =>
      o.sources.map((s) => ["blockId" in s ? "note" : s.bookmarkId ? "star" : "said", s.excerpt]),
    ),
  ).toEqual([
    [
      ["said", slip],
      ["star", slip],
      ["note", "ask to って言っちゃった"],
    ],
  ]);
  expect(state.stumbles).toBe(1);
});

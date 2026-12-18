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
  inputs: AnalysisInput[] = [];
  constructor(
    public look: (
      input: AnalysisInput,
      lookup: LearningLookup,
    ) => AnalysisResult | Promise<AnalysisResult>,
  ) {}
  async analyze(input: AnalysisInput, lookup: LearningLookup) {
    this.inputs.push(input);
    return this.look(input, lookup);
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

function open(analyzer: LearningAnalyzer, date = "2026-12-18") {
  return bootstrap(join(dir, "kotoha.sqlite"), {
    analyzer,
    secrets,
    createLiveSession,
    now: () => noon(date),
  });
}

// One call; a dropped call never confirms session.closed, so its last lines may be cut off.
async function talk(
  app: ReturnType<typeof open>,
  studyId: string,
  lines: [string, string][],
  { dropped = false } = {},
) {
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
    ...(dropped ? [] : [{ type: "session.closed" }]),
  ]);
  app.conversation.end(connectionId);
}

const said = (input: AnalysisInput, text: string) => {
  const u = input.utterances.find((u) => u.text === text);
  if (!u) throw new Error(`no utterance "${text}" in ${JSON.stringify(input)}`);
  return { type: "utterance" as const, utteranceId: u.id };
};
const written = (input: AnalysisInput, text: string) => {
  const b = input.noteBlocks.find((b) => b.text === text);
  if (!b) throw new Error(`no note block "${text}" in ${JSON.stringify(input)}`);
  return { type: "note" as const, blockId: b.id };
};

const ask = { pattern: "ask someone for something", meaning: "人に何かを頼む" };

const heldOf = (app: ReturnType<typeof open>, studyId: string) =>
  app.study.getHistory().find((s) => s.id === studyId)!.held;

test("a mistake resting only on a line cut off by a dropped call is held, not counted as a stumble", async () => {
  const cut = "I asked to my neigh";
  const analyzer = new LookingAnalyzer((input) => ({
    usages: [{ key: "ask", ...ask }],
    knowledge: [],
    observations: [
      { usageKey: "ask", outcome: "mistaken", support: "none", sources: [said(input, cut)] },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [["me", cut]], { dropped: true });
  app.study.finish(study.id);
  await app.study.idle();
  const mistakes = app.learner.recentMistakes({ since: study.date, until: study.date });
  const held = heldOf(app, study.id);
  app.close();

  expect(mistakes).toEqual([]);
  expect(held).toMatchObject([{ reason: "incomplete", sources: [{ excerpt: cut }] }]);
});

test("an unsettled fragment and a line the note contradicts are held with their original text, and the rest is filed", async () => {
  const analyzer = new LookingAnalyzer((input) => ({
    knowledge: [
      {
        kind: "word",
        headword: "distinguish",
        meaning: "区別する",
        examples: [],
        sources: [written(input, "distinguish = 区別する")],
      },
    ],
    held: [
      { excerpt: "bank", reason: "meaning_unsettled", sources: [written(input, "bank って？")] },
      {
        excerpt: "I'm working at bank",
        reason: "transcript_note_mismatch",
        sources: [
          said(input, "I'm walking at bank."),
          written(input, "I'm working at a bank って言った"),
        ],
      },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [["me", "I'm walking at bank."]]);
  app.study.saveNote(
    study.id,
    "bank って？\ndistinguish = 区別する\nI'm working at a bank って言った",
  );
  app.study.finish(study.id);
  await app.study.idle();
  const held = heldOf(app, study.id);
  const library = app.knowledge.search({});
  app.close();

  expect(held.map((h) => [h.reason, h.sources.map((s) => s.excerpt)])).toEqual([
    ["meaning_unsettled", ["bank って？"]],
    ["transcript_note_mismatch", ["I'm walking at bank.", "I'm working at a bank って言った"]],
  ]);
  expect(library.map((i) => i.headword)).toEqual(["distinguish"]);
});

test("held fragments are analyzed again with the note added since, and settle once that succeeds", async () => {
  const analyzer = new LookingAnalyzer((input) => ({
    knowledge: [],
    held: [
      { excerpt: "bank", reason: "meaning_unsettled", sources: [written(input, "bank って？")] },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [["me", "I went to the bank."]]);
  app.study.saveNote(study.id, "bank って？");
  app.study.finish(study.id);
  await app.study.idle();

  app.study.saveNote(study.id, "bank って？\n川の土手のこと");
  analyzer.look = (input) => {
    if (input.noteBlocks.length < 2) throw new Error("the note added since is missing");
    return {
      knowledge: [
        {
          kind: "word",
          headword: "bank",
          meaning: "土手",
          examples: [],
          sources: [written(input, "bank って？"), written(input, "川の土手のこと")],
        },
      ],
    };
  };
  analyzer.inputs = [];
  app.study.reanalyzeHeld(study.id);
  await app.study.idle();
  const input = analyzer.inputs[0]!;
  const held = heldOf(app, study.id);
  const [bank] = app.knowledge.search({ query: "bank" });
  const nothingLeft = app.study.reanalyzeHeld(study.id);
  app.close();

  expect(input.noteBlocks.map((b) => b.text)).toEqual(["bank って？", "川の土手のこと"]);
  expect(input.utterances).toEqual([]);
  expect(held).toEqual([]);
  expect(bank!.meaning).toBe("土手");
  expect(nothingLeft).toBeNull();
});

test("a held re-analysis that fails keeps the fragments held, and its retry still covers them", async () => {
  const analyzer = new LookingAnalyzer((input) => ({
    knowledge: [],
    held: [{ excerpt: "bank", reason: "meaning_unsettled", sources: [said(input, "bank?")] }],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [["me", "bank?"]]);
  app.study.finish(study.id);
  await app.study.idle();

  analyzer.look = () => {
    throw new Error("offline");
  };
  const failed = app.study.reanalyzeHeld(study.id)!;
  await app.study.idle();
  const stillHeld = heldOf(app, study.id).length;
  analyzer.look = () => ({ knowledge: [] });
  analyzer.inputs = [];
  app.study.retry(failed.id);
  await app.study.idle();
  const retried = analyzer.inputs[0]!;
  const held = heldOf(app, study.id);
  app.close();

  expect(stillHeld).toBe(1);
  expect(retried.utterances.map((u) => u.text)).toEqual(["bank?"]);
  expect(held).toEqual([]);
});

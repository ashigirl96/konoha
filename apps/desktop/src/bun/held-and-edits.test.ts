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
    public look: (input: AnalysisInput, lookup: LearningLookup) => AnalysisResult | Promise<AnalysisResult>,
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

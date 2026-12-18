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

const keychain = new Map<string, string>();
const secrets = {
  get: async ({ name }: { name: string }) => keychain.get(name) ?? null,
  set: async ({ name, value }: { name: string; value: string }) => {
    keychain.set(name, value);
  },
};
let liveSessions = 0;
const createLiveSession = async () => ({
  sessionId: `live_${++liveSessions}`,
  answerSdp: "answer",
});

const open = (analyzer: LearningAnalyzer, now?: () => Date) =>
  bootstrap(join(dir, "kotoha.sqlite"), { analyzer, secrets, createLiveSession, now });

const said = (who: "me" | "gpt", event_id: string, delta: string, start_ms: number) => ({
  type: who === "me" ? "session.input_transcript.delta" : "session.output_transcript.delta",
  event_id,
  delta,
  start_ms,
  end_ms: start_ms + 500,
});

// A whole call: connect, receive the events, and end it as the WebView does after flushing.
async function talk(
  app: ReturnType<typeof open>,
  studyId: string,
  events: unknown[],
  { dropped = false } = {},
) {
  await app.conversation.setApiKey("sk-test");
  const { connectionId } = await app.conversation.connect(studyId, "offer");
  app.conversation.record(connectionId, dropped ? events : [...events, { type: "session.closed" }]);
  app.conversation.end(connectionId);
  return connectionId;
}

const utteranceOf = (input: AnalysisInput, text: string) => {
  const u = input.utterances.find((u) => u.text === text);
  if (!u) throw new Error(`no utterance "${text}" in ${JSON.stringify(input)}`);
  return { type: "utterance" as const, utteranceId: u.id };
};

test("a conversation-only session is analyzed, and its item leads back to the utterance", async () => {
  const analyzer = new FixedAnalyzer((input) => ({
    knowledge: [
      {
        kind: "phrase",
        headword: "go hiking",
        meaning: "ハイキングに行く",
        examples: ["I went hiking last weekend."],
        sources: [utteranceOf(input, "I went to hiking last weekend.")],
      },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [
    said("gpt", "e1", "What did you do last weekend?", 0),
    said("me", "e2", "I went to hiking", 2000),
    said("me", "e3", " last weekend.", 2600),
  ]);

  const run = app.study.finish(study.id)!;
  await app.study.idle();
  const again = app.study.finish(study.id);
  await app.study.idle();
  const [item] = app.knowledge.search({ query: "hiking" });
  const source = item!.sources[0]!;
  const cited =
    "utteranceId" in source
      ? app.conversation.get(source.sessionId)?.utterances.find((u) => u.id === source.utteranceId)
      : undefined;
  app.close();

  expect(run.status).toBe("pending");
  expect(again?.id).toBe(run.id);
  expect(analyzer.inputs).toHaveLength(1);
  expect(analyzer.inputs[0]!.utterances.map((u) => [u.speaker, u.text])).toEqual([
    ["partner", "What did you do last weekend?"],
    ["learner", "I went to hiking last weekend."],
  ]);
  expect(source).toMatchObject({ date: study.date, excerpt: "I went to hiking last weekend." });
  expect(cited?.text).toBe("I went to hiking last weekend.");
});

test("after a dropped call, finishing analyzes what was received without counting the cut-off utterance as a mistake", async () => {
  const analyzer = new FixedAnalyzer((input) => ({
    knowledge: [
      {
        kind: "example",
        headword: "I'm looking forward to it.",
        meaning: "楽しみにしている",
        examples: [],
        correction: {
          original: "I'm looking forward to",
          corrected: "I'm looking forward to it.",
          reason: "to の後に目的語が要る",
        },
        sources: [utteranceOf(input, "I'm looking forward to")],
      },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(
    app,
    study.id,
    [
      said("gpt", "e1", "Are you going on the trip?", 0),
      said("me", "e2", "I'm looking forward to", 2000),
    ],
    { dropped: true },
  );

  const run = app.study.finish(study.id)!;
  await app.study.idle();
  const finished = app.study.getAnalysisRun(run.id);
  const [item] = app.knowledge.search({ kind: "example" });
  app.close();

  expect(analyzer.inputs[0]!.utterances.map((u) => [u.text, u.possiblyIncomplete])).toEqual([
    // Neither side's last utterance was confirmed complete.
    ["Are you going on the trip?", true],
    ["I'm looking forward to", true],
  ]);
  expect(finished.status).toBe("succeeded");
  expect(finished.summary?.corrections).toBe(0);
  expect(item?.corrections).toEqual([]);
});

test("an item can rest on both an utterance and a note block, and leads back to each", async () => {
  const analyzer = new FixedAnalyzer((input) => ({
    knowledge: [
      {
        kind: "word",
        headword: "distinguish",
        meaning: "区別する",
        examples: [],
        sources: [
          utteranceOf(input, "How do you say 区別する?"),
          { type: "note", blockId: input.noteBlocks[0]!.id },
        ],
      },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [said("me", "e1", "How do you say 区別する?", 0)]);
  app.study.saveNote(study.id, "distinguish = 区別する");

  app.study.finish(study.id);
  await app.study.idle();
  const [item] = app.knowledge.search({ query: "distinguish" });
  app.close();

  expect(
    item?.sources.map((s) => [s.date, "blockId" in s ? "note" : "utterance", s.excerpt]),
  ).toEqual([
    [study.date, "utterance", "How do you say 区別する?"],
    [study.date, "note", "distinguish = 区別する"],
  ]);
});

test("two conversations on the same day stay apart: each is analyzed once and both appear in the history", async () => {
  const analyzer = new FixedAnalyzer(() => ({ knowledge: [] }));
  let clock = Date.parse("2026-12-18T00:00:00Z");
  const app = open(analyzer, () => new Date((clock += 60_000)));
  const morning = app.study.start();
  await talk(app, morning.id, [said("me", "e1", "Good morning.", 0)]);
  app.study.finish(morning.id);
  await app.study.idle();
  const evening = app.study.start();
  await talk(app, evening.id, [said("me", "e1", "Good evening.", 0)]);
  app.study.finish(evening.id);
  await app.study.idle();
  const day = app.study.getHistory().filter((s) => s.date === morning.date);
  const conversations = day.map((s) => app.conversation.get(s.id)?.utterances.map((u) => u.text));
  app.close();

  expect(analyzer.inputs.map((i) => i.utterances.map((u) => u.text))).toEqual([
    ["Good morning."],
    ["Good evening."],
  ]);
  expect(conversations).toEqual([["Good evening."], ["Good morning."]]);
});

test("an analysis citing an utterance it was not given fails without saving any of its items", async () => {
  const analyzer = new FixedAnalyzer(() => ({
    knowledge: [
      {
        kind: "word",
        headword: "made up",
        meaning: "でっちあげ",
        examples: [],
        sources: [{ type: "utterance", utteranceId: "nowhere/e1" }],
      },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [said("me", "e1", "Hello.", 0)]);
  const run = app.study.finish(study.id)!;
  await app.study.idle();
  const failed = app.study.getAnalysisRun(run.id);
  const library = app.knowledge.search({});
  app.close();

  expect(failed.status).toBe("failed");
  expect(failed.error).toContain("nowhere/e1");
  expect(library).toEqual([]);
});

test("retrying a failed conversation-only run analyzes the same utterances again", async () => {
  let calls = 0;
  const analyzer: LearningAnalyzer & { inputs: AnalysisInput[] } = {
    inputs: [],
    analyze(input) {
      this.inputs.push(input);
      return ++calls === 1
        ? Promise.reject(new Error("overloaded"))
        : Promise.resolve({ knowledge: [] });
    },
  };
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [said("me", "e1", "See you tomorrow.", 0)]);
  const failed = app.study.finish(study.id)!;
  await app.study.idle();
  const retried = app.study.retry(failed.id);
  await app.study.idle();
  const status = app.study.getAnalysisRun(retried.id).status;
  app.close();

  expect(retried.id).not.toBe(failed.id);
  expect(status).toBe("succeeded");
  expect(analyzer.inputs.map((i) => i.utterances.map((u) => u.text))).toEqual([
    ["See you tomorrow."],
    ["See you tomorrow."],
  ]);
});

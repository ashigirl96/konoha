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

class ScriptedAnalyzer implements LearningAnalyzer {
  readonly inputs: AnalysisInput[] = [];
  constructor(public result: (input: AnalysisInput) => Promise<AnalysisResult> | AnalysisResult) {}
  async analyze(input: AnalysisInput) {
    this.inputs.push(input);
    return this.result(input);
  }
}

const keychain = new Map<string, string>();
const secrets = {
  get: async ({ name }: { name: string }) => keychain.get(name) ?? null,
  set: async ({ name, value }: { name: string; value: string }) => {
    keychain.set(name, value);
  },
};
const createLiveSession = async () => ({ sessionId: "live_1", answerSdp: "a" });

let now = new Date("2026-12-18T03:00:00Z");
const open = (analyzer: LearningAnalyzer) =>
  bootstrap(join(dir, "kotoha.sqlite"), { analyzer, secrets, createLiveSession, now: () => now });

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
const wrote = (input: AnalysisInput, text: string) => {
  const b = input.noteBlocks.find((b) => b.text === text);
  if (!b) throw new Error(`no block "${text}" in ${JSON.stringify(input)}`);
  return { type: "note" as const, blockId: b.id };
};

const mistake = "I asked to my neighbor for help.";
const ask = { pattern: "ask someone for something", meaning: "人に何かを頼む" };

// The stumble said aloud and also written down, plus a word only the conversation backs.
const analyzed = (input: AnalysisInput): AnalysisResult => ({
  usages: [{ key: "ask", ...ask }],
  knowledge: [
    {
      kind: "phrase",
      headword: "ask someone for something",
      meaning: "人に何かを頼む",
      examples: [],
      usageKeys: ["ask"],
      sources: [said(input, mistake), wrote(input, mistake)],
    },
    {
      kind: "word",
      headword: "distinguish",
      meaning: "区別する",
      examples: [],
      sources: [said(input, "How do you say 区別する?")],
    },
  ],
  observations: [
    {
      usageKey: "ask",
      outcome: "mistaken",
      support: "none",
      sources: [said(input, mistake), wrote(input, mistake)],
    },
    {
      usageKey: "ask",
      outcome: "used",
      support: "hint",
      retryOf: 0,
      sources: [said(input, "I asked my neighbor for help.")],
    },
  ],
});

async function studied(analyzer: ScriptedAnalyzer) {
  const app = open(analyzer);
  const session = app.study.start();
  await talk(app, session.id, [
    ["me", mistake],
    ["gpt", "Try again without 'to'."],
    ["me", "I asked my neighbor for help."],
    ["me", "How do you say 区別する?"],
  ]);
  app.study.saveNote(session.id, mistake);
  app.study.finish(session.id);
  await app.study.idle();
  return { app, session };
}

test("deleting a conversation shows what it affects, then removes it and every excerpt of it", async () => {
  const { app, session } = await studied(new ScriptedAnalyzer(analyzed));
  const target = { type: "conversation" as const, sessionId: session.id };

  const impact = app.study.deletionImpact(target);
  const library = () =>
    app.knowledge.search({}).map((i) => [i.headword, i.sources.map((s) => s.excerpt)]);
  const before = library();
  app.study.delete(target);
  const [usage] = app.knowledge.search({ query: "ask someone" })[0]!.usages;
  const history = app.learner.history(usage!.id);
  const state = app.learner.state(usage!.id);
  const after = library();
  const conversation = app.conversation.get(session.id);
  app.close();

  expect(impact).toMatchObject({ sources: 4, items: 2, observations: 2, excludedObservations: 1 });
  expect(before).toEqual([
    ["distinguish", ["How do you say 区別する?"]],
    ["ask someone for something", [mistake, mistake]],
  ]);
  expect(conversation).toBeUndefined();
  // Items stay in the library with whatever evidence is left.
  expect(after).toEqual([
    ["distinguish", []],
    ["ask someone for something", [mistake]],
  ]);
  // The retry lost its only evidence, so it no longer counts; the stumble still has the note.
  expect(history.map((o) => [o.label, o.sources.map((s) => "blockId" in s)])).toEqual([
    ["誤った形で言った", [true]],
  ]);
  expect(state).toMatchObject({ proficiency: null, stumbles: 1 });
});

test("deleting a note offers to delete the same sentence left in review items and other days' notes", async () => {
  const analyzer = new ScriptedAnalyzer((input) => ({
    knowledge: input.noteBlocks.some((b) => b.text === mistake)
      ? [
          {
            kind: "example",
            headword: "I asked my neighbor for help.",
            meaning: "隣の人に助けを求めた",
            examples: [],
            correction: {
              original: mistake,
              corrected: "I asked my neighbor for help.",
              reason: "",
            },
            sources: [wrote(input, mistake)],
          },
        ]
      : [],
  }));
  const app = open(analyzer);
  now = new Date("2026-12-16T03:00:00Z");
  const dec16 = app.study.start();
  app.study.saveNote(dec16.id, mistake);
  app.study.finish(dec16.id);
  await app.study.idle();
  now = new Date("2026-12-18T03:00:00Z");
  const dec18 = app.study.start();
  app.study.saveNote(dec18.id, `distinguish\n${mistake}`);
  const target = { type: "note" as const, date: "2026-12-16" };

  const impact = app.study.deletionImpact(target);
  app.study.delete(target, {
    itemIds: impact.sameText.items.map((i) => i.id),
    noteBlocks: impact.sameText.noteBlocks,
  });
  const library = app.knowledge.search({});
  const notes = [app.note.get("2026-12-16"), app.note.get("2026-12-18")];
  app.close();

  expect(impact.sameText.items.map((i) => i.headword)).toEqual(["I asked my neighbor for help."]);
  expect(impact.sameText.noteBlocks.map((b) => [b.date, b.text])).toEqual([
    ["2026-12-18", mistake],
  ]);
  expect(library).toEqual([]);
  expect(notes.map((n) => n.blocks.map((b) => b.text))).toEqual([[], ["distinguish"]]);
});

test("a retry after deleting the conversation sends only what is left, and nothing when nothing is", async () => {
  const analyzer = new ScriptedAnalyzer(() => Promise.reject(new Error("overloaded")));
  const { app, session } = await studied(analyzer);
  const run = app.study.getHistory()[0]!.analysisRun!;

  app.study.delete({ type: "conversation", sessionId: session.id });
  app.study.retry(run.id);
  await app.study.idle();
  const failedAgain = app.study.getHistory()[0]!.analysisRun!;
  app.study.delete({ type: "note", date: session.date });
  const sent = analyzer.inputs.length;
  const untouched = app.study.retry(failedAgain.id);
  app.close();

  expect(run.status).toBe("failed");
  expect(analyzer.inputs[1]).toMatchObject({ noteBlocks: [{ text: mistake }], utterances: [] });
  expect(failedAgain).toMatchObject({ status: "failed" });
  expect(untouched).toEqual(failedAgain);
  expect(analyzer.inputs.length).toBe(sent);
});

test("an analysis running while its conversation is deleted saves nothing that rests on it", async () => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const analyzer = new ScriptedAnalyzer(async (input) => {
    await released;
    return analyzed(input);
  });
  const app = open(analyzer);
  const session = app.study.start();
  await talk(app, session.id, [
    ["me", mistake],
    ["gpt", "Try again without 'to'."],
    ["me", "I asked my neighbor for help."],
    ["me", "How do you say 区別する?"],
  ]);
  app.study.saveNote(session.id, mistake);
  const run = app.study.finish(session.id)!;
  await Bun.sleep(0);

  app.study.delete({ type: "conversation", sessionId: session.id });
  release();
  await app.study.idle();
  const finished = app.study.getAnalysisRun(run.id);
  const library = app.knowledge.search({});
  const history = app.learner.history(library[0]!.usages[0]!.id);
  app.close();

  expect(finished.status).toBe("succeeded");
  expect(library.map((i) => [i.headword, i.sources.map((s) => s.excerpt)])).toEqual([
    ["ask someone for something", [mistake]],
  ]);
  expect(history.map((o) => [o.label, o.sources.length])).toEqual([["誤った形で言った", 1]]);
});

test("deleting a review item unlinks only the item; its usage, conversation, note and history stay", async () => {
  const { app, session } = await studied(new ScriptedAnalyzer(analyzed));
  const [item] = app.knowledge.search({ query: "ask someone" });

  const impact = app.knowledge.itemDeletionImpact(item!.id);
  app.knowledge.deleteItem(item!.id);
  const library = app.knowledge.search({}).map((i) => i.headword);
  const history = app.learner.history(item!.usages[0]!.id);
  const utterances = app.conversation.get(session.id)!.utterances.length;
  const note = app.note.get(session.date).blocks.map((b) => b.text);
  app.close();

  expect(impact).toEqual({ sources: 2, usages: 1 });
  expect(library).toEqual(["distinguish"]);
  expect(history.map((o) => o.label)).toEqual(["誤った形で言った", "ヒントで言い直せた"]);
  expect(utterances).toBe(4);
  expect(note).toEqual([mistake]);
});

const example = (input: AnalysisInput, text: string, existingItemId?: string): AnalysisResult => ({
  knowledge: [
    {
      existingItemId,
      kind: "example",
      headword: "I asked my neighbor for help.",
      meaning: "隣の人に助けを求めた",
      examples: [],
      sources: [wrote(input, text)],
    },
  ],
});

test("a deleted item does not come back when its source is analyzed again, but a new source brings it back", async () => {
  const analyzer = new ScriptedAnalyzer((input) => example(input, input.noteBlocks[0]!.text));
  const app = open(analyzer);
  now = new Date("2026-12-16T03:00:00Z");
  const dec16 = app.study.start();
  app.study.saveNote(dec16.id, mistake);
  app.study.finish(dec16.id);
  await app.study.idle();
  app.knowledge.deleteItem(app.knowledge.search({})[0]!.id);

  app.study.saveNote(dec16.id, "I asked to my neighbor for help!");
  const again = app.study.finish(dec16.id)!;
  await app.study.idle();
  const afterReanalysis = app.knowledge.search({});
  now = new Date("2026-12-18T03:00:00Z");
  const dec18 = app.study.start();
  app.study.saveNote(dec18.id, mistake);
  app.study.finish(dec18.id);
  await app.study.idle();
  const afterNewSource = app.knowledge.search({});
  const reanalyzed = app.study.getAnalysisRun(again.id);
  app.close();

  expect(analyzer.inputs[1]!.noteBlocks[0]!.id).toBe(analyzer.inputs[0]!.noteBlocks[0]!.id);
  expect(reanalyzed).toMatchObject({ status: "succeeded", summary: { newItems: 0 } });
  expect(afterReanalysis).toEqual([]);
  expect(afterNewSource.map((i) => i.sources.map((s) => s.date))).toEqual([["2026-12-18"]]);
});

test("an analysis running while an item is deleted does not add to it or recreate it", async () => {
  const analyzer = new ScriptedAnalyzer((input) => example(input, mistake));
  const app = open(analyzer);
  const session = app.study.start();
  app.study.saveNote(session.id, mistake);
  app.study.finish(session.id);
  await app.study.idle();
  const [item] = app.knowledge.search({});
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  analyzer.result = async (input) => {
    await released;
    return example(input, "I asked my friend for advice.", item!.id);
  };
  app.study.saveNote(session.id, `${mistake}\nI asked my friend for advice.`);
  const run = app.study.finish(session.id)!;
  await Bun.sleep(0);

  app.knowledge.deleteItem(item!.id);
  release();
  await app.study.idle();
  const finished = app.study.getAnalysisRun(run.id);
  const library = app.knowledge.search({});
  app.close();

  expect(finished.status).toBe("succeeded");
  expect(library).toEqual([]);
});

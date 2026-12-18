import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AnalysisInput, LearningAnalyzer } from "@kotoha/analysis/contract";

import { bootstrap } from "./bootstrap";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const keychain = new Map<string, string>();
const secrets = {
  get: async ({ name }: { name: string }) => keychain.get(name) ?? null,
  set: async ({ name, value }: { name: string; value: string }) => {
    keychain.set(name, value);
  },
};
const createLiveSession = async () => ({ sessionId: "live", answerSdp: "answer" });

const inputs: AnalysisInput[] = [];
const analyzer: LearningAnalyzer = {
  analyze(input) {
    inputs.push(input);
    return Promise.resolve({ knowledge: [] });
  },
};
const open = () => bootstrap(join(dir, "kotoha.sqlite"), { analyzer, secrets, createLiveSession });

const said = (who: "me" | "gpt", event_id: string, delta: string, start_ms: number) => ({
  type: who === "me" ? "session.input_transcript.delta" : "session.output_transcript.delta",
  event_id,
  delta,
  start_ms,
  end_ms: start_ms + 500,
});

async function call(app: ReturnType<typeof open>) {
  await app.conversation.setApiKey("sk-test");
  const study = app.study.start();
  const { connectionId } = await app.conversation.connect(study.id, "offer");
  return { study, connectionId };
}

// Each bookmark as the text of the utterance it marks and how it was made.
const marked = (app: ReturnType<typeof open>, studyId: string) => {
  const view = app.conversation.get(studyId)!;
  return view.bookmarks.map((b) => [
    view.utterances.find((u) => u.id === b.utteranceId)?.text,
    b.methods,
  ]);
};
const utteranceId = (app: ReturnType<typeof open>, studyId: string, text: string) =>
  app.conversation.get(studyId)!.utterances.find((u) => u.text === text)!.id;

test("a star can go on either side's utterance, and can be taken off and put on another", async () => {
  const app = open();
  const { study, connectionId } = await call(app);
  app.conversation.record(connectionId, [
    said("gpt", "e1", "What did you do?", 0),
    said("me", "e2", "I went to hiking.", 2000),
  ]);

  app.conversation.setBookmark(utteranceId(app, study.id, "What did you do?"), true);
  app.conversation.setBookmark(utteranceId(app, study.id, "I went to hiking."), true);
  const both = marked(app, study.id);
  app.conversation.setBookmark(utteranceId(app, study.id, "What did you do?"), false);
  const one = marked(app, study.id);
  app.conversation.setBookmark(utteranceId(app, study.id, "What did you do?"), true);
  const again = marked(app, study.id);
  app.close();

  expect(both).toEqual([
    ["What did you do?", ["star"]],
    ["I went to hiking.", ["star"]],
  ]);
  expect(one).toEqual([["I went to hiking.", ["star"]]]);
  expect(again).toEqual(both);
});

test("starring an utterance that does not exist is refused", async () => {
  const app = open();
  const { connectionId } = await call(app);
  expect(() => app.conversation.setBookmark(`${connectionId}/nowhere`, true)).toThrow();
  app.close();
});

test("the shortcut pressed mid-utterance marks the whole utterance once the rest arrives", async () => {
  const app = open();
  const { study, connectionId } = await call(app);
  app.conversation.record(connectionId, [
    said("gpt", "e1", "How was it?", 0),
    said("me", "e2", "It was", 2000),
    // The WebView marks the last fragment it had received when the key was pressed.
    { type: "bookmark.shortcut", id: "b1", event_id: "e2" },
  ]);
  const midway = marked(app, study.id);
  app.conversation.record(connectionId, [
    { type: "bookmark.shortcut", id: "b1", event_id: "e2" },
    said("me", "e3", " really exhausting.", 2600),
  ]);
  const done = marked(app, study.id);
  app.close();

  expect(midway).toEqual([["It was", ["shortcut"]]]);
  expect(done).toEqual([["It was really exhausting.", ["shortcut"]]]);
});

test("a shortcut and a star on the same utterance are one bookmark", async () => {
  const app = open();
  const { study, connectionId } = await call(app);
  app.conversation.record(connectionId, [
    said("gpt", "e1", "Take it easy.", 0),
    said("gpt", "e2", " See you.", 600),
    { type: "bookmark.shortcut", id: "b1", event_id: "e2" },
  ]);
  app.conversation.setBookmark(utteranceId(app, study.id, "Take it easy. See you."), true);
  const view = app.conversation.get(study.id)!;
  app.close();

  expect(view.bookmarks).toHaveLength(1);
  expect(view.bookmarks[0]!.methods).toEqual(["shortcut", "star"]);
});

test("a star follows its fragment when the utterance bounds move", async () => {
  const app = open();
  const { study, connectionId } = await call(app);
  app.conversation.record(connectionId, [
    said("me", "e1", "I went", 0),
    said("me", "e3", " hiking.", 2000),
  ]);
  app.conversation.setBookmark(utteranceId(app, study.id, "hiking."), true);
  const before = marked(app, study.id);
  // A late fragment fills the pause, so the two utterances become one.
  app.conversation.record(connectionId, [said("me", "e2", " to", 1000)]);
  const after = marked(app, study.id);
  app.close();

  expect(before).toEqual([["hiking.", ["star"]]]);
  expect(after).toEqual([["I went to hiking.", ["star"]]]);
});

test("saying 今の表現、覚えておきたい marks the utterance before it, and stays off once unstarred", async () => {
  const app = open();
  const { study, connectionId } = await call(app);
  app.conversation.record(connectionId, [
    said("gpt", "e1", "That's a long shot.", 0),
    said("me", "e2", "今の表現、", 2000),
  ]);
  app.conversation.record(connectionId, [said("me", "e3", "覚えておきたい。", 2600)]);
  const spoken = marked(app, study.id);
  app.conversation.setBookmark(utteranceId(app, study.id, "That's a long shot."), false);
  app.conversation.record(connectionId, [said("me", "e4", "Thanks.", 4000)]);
  const unstarred = marked(app, study.id);
  app.close();

  expect(spoken).toEqual([["That's a long shot.", ["voice"]]]);
  expect(unstarred).toEqual([]);
});

test("bookmarks go into the analysis input, and the spoken command does not", async () => {
  const app = open();
  const { study, connectionId } = await call(app);
  app.conversation.record(connectionId, [
    said("gpt", "e1", "It's a piece of cake.", 0),
    said("me", "e2", "今の表現覚えておきたい", 2000),
    said("gpt", "e3", "Got it.", 4000),
    said("me", "e4", "I was so tired.", 6000),
    { type: "bookmark.shortcut", id: "b1", event_id: "e4" },
  ]);
  app.conversation.end(connectionId);
  const view = app.conversation.get(study.id)!;
  app.study.finish(study.id);
  await app.study.idle();
  app.close();
  const input = inputs.at(-1)!;
  const textOf = (id: string) => input.utterances.find((u) => u.id === id)?.text;

  expect(input.utterances.map((u) => u.text)).toEqual([
    "It's a piece of cake.",
    "Got it.",
    "I was so tired.",
  ]);
  expect(input.bookmarks.map((b) => textOf(b.utteranceId))).toEqual([
    "It's a piece of cake.",
    "I was so tired.",
  ]);
  expect(input.bookmarks.map((b) => b.id)).toEqual(view.bookmarks.map((b) => b.id));
});

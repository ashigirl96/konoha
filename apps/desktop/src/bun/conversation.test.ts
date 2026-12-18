import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LiveSessionRequest } from "@kotoha/conversation/server";

import { bootstrap } from "./bootstrap";

let dir: string;
let dbPath: string;
let keychain: Map<string, string>;
let liveRequests: LiveSessionRequest[];

const secrets = {
  get: async ({ service, name }: { service: string; name: string }) =>
    keychain.get(`${service}/${name}`) ?? null,
  set: async ({ service, name, value }: { service: string; name: string; value: string }) => {
    keychain.set(`${service}/${name}`, value);
  },
};
const createLiveSession = async (request: LiveSessionRequest) => {
  liveRequests.push(request);
  return { sessionId: `live_${liveRequests.length}`, answerSdp: `answer-to:${request.offerSdp}` };
};
const open = () => bootstrap(dbPath, { secrets, createLiveSession });
const said = (who: "me" | "gpt", event_id: string, delta: string, start_ms: number) => ({
  type: who === "me" ? "session.input_transcript.delta" : "session.output_transcript.delta",
  event_id,
  delta,
  start_ms,
  end_ms: start_ms + 500,
});
const lines = (app: ReturnType<typeof open>, studyId: string) =>
  app.conversation.get(studyId)?.utterances.map((u) => [u.speaker, u.startMs, u.text]);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
  dbPath = join(dir, "kotoha.sqlite");
  keychain = new Map();
  liveRequests = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("connecting uses the stored OpenAI key and returns only what the WebView needs", async () => {
  const app = open();
  const study = app.study.start();
  expect(await app.conversation.hasApiKey()).toBe(false);
  await expect(app.conversation.connect(study.id, "offer-1")).rejects.toThrow();

  await app.conversation.setApiKey("sk-test");
  const connection = await app.conversation.connect(study.id, "offer-1");
  app.close();

  expect(await open().conversation.hasApiKey()).toBe(true);
  expect(Object.keys(connection).toSorted()).toEqual(["answerSdp", "connectionId"]);
  expect(connection.answerSdp).toBe("answer-to:offer-1");
  expect(liveRequests).toHaveLength(1);
  expect(liveRequests[0]?.apiKey).toBe("sk-test");
  expect(liveRequests[0]?.instructions).toMatch(/do not correct/i);
});

test("utterances from both sides are saved as they arrive, and a resent batch is stored once", async () => {
  const app = open();
  const study = app.study.start();
  await app.conversation.setApiKey("sk-test");
  const { connectionId } = await app.conversation.connect(study.id, "offer");

  const batch = [said("gpt", "e1", "Hi! How are you?", 0), said("me", "e2", "Good, thanks.", 2000)];
  app.conversation.record(connectionId, batch);
  // The WebView resends when it did not get the acknowledgement.
  app.conversation.record(connectionId, [...batch, said("me", "e3", " And you?", 2600)]);
  app.close();

  expect(lines(open(), study.id)).toEqual([
    ["partner", 0, "Hi! How are you?"],
    ["learner", 2000, "Good, thanks. And you?"],
  ]);
});

test("a dropped call keeps what was received, and reconnecting continues the same conversation", async () => {
  const app = open();
  const study = app.study.start();
  await app.conversation.setApiKey("sk-test");
  const first = await app.conversation.connect(study.id, "offer-1");
  app.conversation.record(first.connectionId, [said("me", "e1", "Last weekend I", 0)]);
  app.conversation.end(first.connectionId);
  const second = await app.conversation.connect(study.id, "offer-2");
  app.conversation.record(second.connectionId, [
    said("gpt", "e1", "Sorry, we got cut off.", 0),
    { type: "session.closed" },
  ]);
  app.conversation.end(second.connectionId);
  const view = app.conversation.get(study.id)!;
  app.close();

  expect(second.connectionId).not.toBe(first.connectionId);
  expect(view.connections.map((c) => [c.id, c.state])).toEqual([
    [first.connectionId, "gapPossible"],
    [second.connectionId, "closed"],
  ]);
  expect(view.utterances.map((u) => [u.text, u.possiblyIncomplete])).toEqual([
    ["Last weekend I", true],
    ["Sorry, we got cut off.", false],
  ]);
});

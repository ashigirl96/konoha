import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LiveSessionRequest } from "@kotoha/conversation/server";

import { bootstrap } from "./bootstrap";

let dir: string;
let liveRequests: LiveSessionRequest[];

const keychain = new Map<string, string>();
const secrets = {
  get: async () => keychain.get("openai") ?? null,
  set: async ({ value }: { value: string }) => {
    keychain.set("openai", value);
  },
};
const createLiveSession = async (request: LiveSessionRequest) => {
  liveRequests.push(request);
  return { sessionId: `live_${liveRequests.length}`, answerSdp: "answer" };
};
const open = () => bootstrap(join(dir, "kotoha.sqlite"), { secrets, createLiveSession });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
  liveRequests = [];
  keychain.set("openai", "sk-test");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a fresh install talks in English, a little slowly, with the standard voice and patient turn-taking", async () => {
  const app = open();
  expect(app.conversation.getSettings()).toEqual({
    explanation: "japaneseOnRequest",
    speed: "slightlySlow",
    voice: "marin",
    correction: "onRequest",
    responseWait: "long",
    customInstructions: "",
  });

  await app.conversation.connect(app.study.start().id, "offer");
  app.close();

  const [request] = liveRequests;
  expect(request?.voice).toBe("marin");
  expect(request?.instructions).toMatch(/briefly in Japanese/);
  expect(request?.instructions).toMatch(/a little slower than usual/);
  expect(request?.instructions).toMatch(/unless they explicitly ask/);
  expect(request?.instructions).toMatch(/wait instead of asking another question/);
});

test("changed settings survive a restart and shape the next conversation", async () => {
  const app = open();
  app.conversation.saveSettings({
    explanation: "englishOnly",
    speed: "natural",
    voice: "cedar",
    correction: "brief",
    responseWait: "normal",
    customInstructions: "Ask one question at a time.",
  });
  app.close();

  const restarted = open();
  await restarted.conversation.connect(restarted.study.start().id, "offer");
  restarted.close();

  const [request] = liveRequests;
  expect(request?.voice).toBe("cedar");
  expect(request?.instructions).toMatch(/Always speak English/);
  expect(request?.instructions).toMatch(/natural pace/);
  expect(request?.instructions).toMatch(/one short hint and let them try again/);
  expect(request?.instructions).toMatch(/Ask one question at a time\./);
  expect(request?.instructions).not.toMatch(
    /a little slower|unless they explicitly ask|in Japanese/,
  );
});

test("settings outside the offered choices are refused and the saved ones stay", () => {
  const app = open();
  expect(() =>
    app.conversation.saveSettings({ ...app.conversation.getSettings(), voice: "nobody" }),
  ).toThrow();
  expect(app.conversation.getSettings().voice).toBe("marin");
  app.close();
});

test("a study keeps the settings it talked with after they change, even when it reconnects", async () => {
  const app = open();
  const before = app.study.start();
  await app.conversation.connect(before.id, "offer-1");
  app.conversation.saveSettings({
    ...app.conversation.getSettings(),
    voice: "sage",
    speed: "slow",
  });
  await app.conversation.connect(before.id, "offer-2");
  const after = app.study.start();
  await app.conversation.connect(after.id, "offer-3");
  app.close();

  const reopened = open();
  expect(reopened.conversation.get(before.id)?.settings).toMatchObject({
    voice: "marin",
    speed: "slightlySlow",
  });
  expect(reopened.conversation.get(after.id)?.settings).toMatchObject({
    voice: "sage",
    speed: "slow",
  });
  reopened.close();
  expect(liveRequests.map((r) => r.voice)).toEqual(["marin", "marin", "sage"]);
});

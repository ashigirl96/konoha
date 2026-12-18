import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LearningAnalyzer } from "@kotoha/analysis/contract";

import { bootstrap } from "./bootstrap";

process.env.TZ = "Asia/Tokyo";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const analyzer: LearningAnalyzer = {
  analyze: () => Promise.resolve({ knowledge: [] }),
};
const keychain = new Map<string, string>();
const secrets = {
  get: async ({ name }: { name: string }) => keychain.get(name) ?? null,
  set: async ({ name, value }: { name: string; value: string }) => {
    keychain.set(name, value);
  },
};
const createLiveSession = async () => ({ sessionId: "live_1", answerSdp: "a" });
const now = new Date("2026-12-18T03:00:00Z");
const open = () =>
  bootstrap(join(dir, "kotoha.sqlite"), { analyzer, secrets, createLiveSession, now: () => now });

test("each send to OpenAI and Anthropic is logged with when, where and what, but never the text or the key", async () => {
  const app = open();
  const session = app.study.start();
  keychain.clear();
  const refused = await app.conversation.connect(session.id, "offer").catch(() => "refused");
  await app.conversation.setApiKey("sk-secret-openai");
  const { connectionId } = await app.conversation.connect(session.id, "offer");
  app.conversation.record(connectionId, [
    {
      type: "session.input_transcript.delta",
      event_id: "e1",
      delta: "I went to hiking.",
      start_ms: 0,
      end_ms: 500,
    },
    { type: "bookmark.shortcut", id: "k1", event_id: "e1" },
    { type: "session.closed" },
  ]);
  app.conversation.end(connectionId);
  app.study.saveNote(session.id, "a private note\nanother line");
  app.study.finish(session.id);
  await app.study.idle();
  const sends = app.study.sends();
  app.close();

  expect(refused).toBe("refused");
  expect(sends).toEqual([
    {
      id: expect.any(String),
      sentAt: "2026-12-18T03:00:00.000Z",
      destination: "anthropic",
      scope: {
        kind: "analysis",
        studySessionId: session.id,
        date: "2026-12-18",
        noteBlocks: 2,
        utterances: 1,
        bookmarks: 1,
      },
    },
    {
      id: expect.any(String),
      sentAt: "2026-12-18T03:00:00.000Z",
      destination: "openai",
      scope: { kind: "liveSession", studySessionId: session.id, date: "2026-12-18" },
    },
  ]);
  const logged = JSON.stringify(sends);
  for (const secret of ["sk-secret", "hiking", "private note", "offer"])
    expect(logged).not.toContain(secret);
});

test("send history can be deleted one entry at a time or all at once", async () => {
  const app = open();
  await app.conversation.setApiKey("sk-test");
  for (let i = 0; i < 3; i++) await app.conversation.connect(app.study.start().id, "offer");
  const [newest, ...rest] = app.study.sends();

  app.study.deleteSends([newest!.id]);
  const afterOne = app.study.sends();
  app.study.deleteSends(afterOne.map((s) => s.id));
  const afterAll = app.study.sends();
  app.close();

  expect(afterOne).toEqual(rest);
  expect(afterAll).toEqual([]);
});

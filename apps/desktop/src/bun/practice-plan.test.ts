import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AnalysisInput, AnalysisResult, LearningAnalyzer } from "@kotoha/analysis/contract";
import type { LiveSessionRequest } from "@kotoha/conversation/server";

import { bootstrap } from "./bootstrap";

process.env.TZ = "Asia/Tokyo";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kotoha-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

class DayAnalyzer implements LearningAnalyzer {
  inputs: AnalysisInput[] = [];
  look: (input: AnalysisInput) => AnalysisResult = () => ({ knowledge: [] });
  analyze(input: AnalysisInput) {
    this.inputs.push(input);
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

type Line = string | { practice: true } | { chat: true };

function open(options: Parameters<typeof bootstrap>[1] = {}) {
  const analyzer = new DayAnalyzer();
  const sessions: LiveSessionRequest[] = [];
  let now = new Date("2026-12-18T03:00:00Z");
  const app = bootstrap(join(dir, "kotoha.sqlite"), {
    analyzer,
    secrets,
    createLiveSession: async (request) => {
      sessions.push(request);
      return { sessionId: `live_${sessions.length}`, answerSdp: "a" };
    },
    now: () => now,
    ...options,
  });
  const at = (date: string) => {
    now = new Date(`${date}T03:00:00Z`);
  };
  // One study day: the learner writes `note` lines and talks; `{ practice: true }` is where GPT-Live
  // acknowledged the switch to practice.
  const day = async (
    date: string,
    { note = [], lines = [] }: { note?: string[]; lines?: Line[] },
    look: (input: AnalysisInput) => AnalysisResult,
  ) => {
    at(date);
    analyzer.look = look;
    const study = app.study.start();
    if (note.length > 0) app.study.saveNote(study.id, note.join("\n"));
    if (lines.length > 0) {
      await app.conversation.setApiKey("sk-test");
      const { connectionId } = await app.conversation.connect(study.id, "offer");
      app.conversation.record(connectionId, [
        ...lines.map((line, i) =>
          typeof line === "string"
            ? {
                type: "session.input_transcript.delta",
                event_id: `${date}-e${i}`,
                delta: line,
                start_ms: i * 5000,
                end_ms: i * 5000 + 1000,
              }
            : {
                type: "section.started",
                event_id: `${date}-s${i}`,
                section: "practice" in line ? "practice" : "chat",
                start_ms: i * 5000,
              },
        ),
        { type: "session.closed" },
      ]);
      app.conversation.end(connectionId);
    }
    app.study.finish(study.id);
    await app.study.idle();
    return study;
  };
  return { app, day, at, analyzer, sessions };
}

const said = (input: AnalysisInput, text: string) => {
  const u = input.utterances.find((u) => u.text === text);
  if (!u) throw new Error(`no utterance "${text}"`);
  return { type: "utterance" as const, utteranceId: u.id };
};

test("utterances after GPT-Live took the switch to practice reach the analysis as practice", async () => {
  const { app, day, analyzer } = open();

  await day(
    "2026-12-18",
    { lines: ["I went hiking.", { practice: true }, "Could you help me?", { chat: true }, "Bye."] },
    (input) => ({
      usages: [{ key: "u", pattern: "Could you help me?", meaning: "頼む" }],
      knowledge: [],
      observations: [
        {
          usageKey: "u",
          outcome: "mistaken",
          support: "none",
          sources: [said(input, "Could you help me?")],
        },
      ],
    }),
  );

  expect(analyzer.inputs[0]!.utterances.map((u) => [u.text, u.section ?? "chat"])).toEqual([
    ["I went hiking.", "chat"],
    ["Could you help me?", "practice"],
    ["Bye.", "chat"],
  ]);
  const [{ usageId }] = app.learner.board() as [{ usageId: string }];
  expect(app.learner.history(usageId).map((o) => o.section)).toEqual(["practice"]);
  app.close();
});

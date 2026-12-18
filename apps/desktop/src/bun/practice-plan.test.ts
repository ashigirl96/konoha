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
  const { usageId } = app.learner.board()[0]!;
  expect(app.learner.history(usageId).map((o) => o.section)).toEqual(["practice"]);
  app.close();
});

const block = (input: AnalysisInput, text: string) => {
  const b = input.noteBlocks.find((b) => b.text === text);
  if (!b) throw new Error(`no note block "${text}"`);
  return { type: "note" as const, blockId: b.id };
};

type Seen = { word: string; outcome: "mistaken" | "noEnglish"; scene?: string };
// Each note line is its own usage (reused across days by pattern), written down as a stumble.
const stumbles =
  (app: ReturnType<typeof open>["app"], seen: Seen[]) =>
  (input: AnalysisInput): AnalysisResult => {
    const existing = new Map(
      app.knowledge.search({}).flatMap((i) => i.usages.map((u) => [u.pattern, u.id])),
    );
    return {
      usages: seen.map(({ word }) => ({
        key: word,
        existingUsageId: existing.get(word),
        pattern: word,
        meaning: `${word} の意味`,
      })),
      knowledge: seen.map(({ word }) => ({
        kind: "phrase" as const,
        headword: word,
        meaning: `${word} の意味`,
        examples: [],
        usageKeys: [word],
        sources: [block(input, word)],
      })),
      observations: seen.map(({ word, outcome, scene }) => ({
        usageKey: word,
        outcome,
        support: "none" as const,
        scene,
        sources: [block(input, word)],
      })),
    };
  };
const noteOf = (seen: Seen[]) => ({ note: seen.map((s) => s.word) });
const study = (o: ReturnType<typeof open>, date: string, seen: Seen[]) =>
  o.day(date, noteOf(seen), stumbles(o.app, seen));
const usageIdOf = (app: ReturnType<typeof open>["app"], pattern: string) =>
  app.knowledge
    .search({})
    .flatMap((i) => i.usages)
    .find((u) => u.pattern === pattern)!.id;

test("the first study starts in free conversation, and a question asked once is not yet a weakness", async () => {
  const o = open();
  expect(o.app.study.getPracticePlan().current).toMatchObject({ themes: [], practice: null });
  expect(o.app.study.getPracticePlan().current.chat).toContain("自由");

  await study(o, "2026-12-18", [{ word: "ask someone for something", outcome: "noEnglish" }]);

  expect(o.app.learner.board().map((s) => s.status)).toEqual(["practicing"]);
  expect(o.app.study.getPracticePlan().current).toMatchObject({ themes: [], practice: null });
  o.app.close();
});

test("a stumble repeated on another day becomes a theme with its reason, dates and scene", async () => {
  const o = open();
  const ask = "ask someone for something";
  await study(o, "2026-12-10", [{ word: ask, outcome: "noEnglish" }]);
  await study(o, "2026-12-17", [
    { word: ask, outcome: "mistaken", scene: "旅行中に荷物を一人で運べなかった" },
  ]);

  const { current } = o.app.study.getPracticePlan();
  expect(current.themes).toEqual([
    {
      usageId: usageIdOf(o.app, ask),
      pattern: ask,
      meaning: `${ask} の意味`,
      scene: "旅行中に荷物を一人で運べなかった",
      reason: "別の日にもつまずいた",
      dates: ["2026-12-10", "2026-12-17"],
    },
  ]);
  expect(current.practice).toContain("旅行中に荷物を一人で運べなかった");
  expect(current.practice).toContain(ask);
  o.app.close();
});

test("asked to see again comes first, then repeated stumbles, then the learner's own pick; recently said drops and only two are chosen", async () => {
  const o = open();
  const twice = (word: string) => [{ word, outcome: "mistaken" as const }];
  await study(o, "2026-12-01", [...twice("stale"), ...twice("said"), ...twice("repeated")]);
  await study(o, "2026-12-02", twice("stale"));
  await study(o, "2026-12-16", [
    ...twice("said"),
    ...twice("repeated"),
    { word: "again", outcome: "noEnglish" },
    { word: "mine", outcome: "noEnglish" },
  ]);
  const itemOf = (pattern: string) =>
    o.app.knowledge.search({}).find((i) => i.usages.some((u) => u.pattern === pattern))!.id;
  o.at("2026-12-17");
  o.app.study.review(itemOf("again"), "again");
  o.app.study.review(itemOf("said"), "said");
  o.app.learner.setStatus(usageIdOf(o.app, "mine"), "practicing");

  const plan = o.app.study.generatePracticePlan();

  expect(plan.themes.map((t) => [t.pattern, t.reason, t.dates])).toEqual([
    ["again", "復習で「もう一度」を選んだ", ["2026-12-17"]],
    ["repeated", "別の日にもつまずいた", ["2026-12-01", "2026-12-16"]],
  ]);
  expect(o.app.study.getPracticePlan().current.id).toBe(plan.id);

  const later = o.app.study.excludeFromPracticePlan(usageIdOf(o.app, "again"));
  expect(later.themes.map((t) => [t.pattern, t.reason])).toEqual([
    ["repeated", "別の日にもつまずいた"],
    ["mine", "練習したい表現として選んだ"],
  ]);
  const last = o.app.study.excludeFromPracticePlan(usageIdOf(o.app, "repeated"));
  // "said" was said at the last review, and "stale" stumbled more than 14 days ago.
  expect(last.themes.map((t) => t.pattern)).toEqual(["mine", "said"]);
  o.app.close();
});

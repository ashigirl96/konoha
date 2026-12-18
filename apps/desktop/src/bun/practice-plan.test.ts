import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AnalysisInput, AnalysisResult, LearningAnalyzer } from "@kotoha/analysis/contract";
import type { LiveSessionRequest } from "@kotoha/conversation/server";
import { copyTextOf } from "@kotoha/study/contract";
import { templatePracticePlan } from "@kotoha/study/server";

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

const ask = "ask someone for something";
const twoDays = async (o: ReturnType<typeof open>) => {
  await study(o, "2026-12-10", [{ word: ask, outcome: "noEnglish" }]);
  await study(o, "2026-12-17", [{ word: ask, outcome: "mistaken", scene: "荷物を運べなかった" }]);
};

test("a plan the learner edited is kept, and a newer plan shows beside it until they switch", async () => {
  const o = open();
  await twoDays(o);
  const generated = o.app.study.getPracticePlan().current;

  const edited = o.app.study.editPracticePlan({
    chat: "Let's chat.",
    practice: "Ask me to ask for help.",
  });
  await study(o, "2026-12-18", [{ word: "might", outcome: "mistaken" }]);

  const state = o.app.study.getPracticePlan();
  expect(state.current).toMatchObject({
    id: edited.id,
    edited: true,
    chat: "Let's chat.",
    practice: "Ask me to ask for help.",
    themes: generated.themes,
  });
  expect(state.proposal?.themes.map((t) => t.pattern)).toEqual([ask, "might"]);
  expect(copyTextOf(state.current)).toBe("Let's chat.\n\nAsk me to ask for help.");

  o.app.study.discardPracticePlanEdit();
  expect(o.app.study.getPracticePlan()).toMatchObject({
    current: { id: state.proposal!.id, edited: false },
    proposal: null,
  });
  o.app.close();
});

test("the copied body holds both the chat and the practice instructions", async () => {
  const o = open();
  await twoDays(o);

  const { current } = o.app.study.getPracticePlan();

  expect(copyTextOf(current)).toBe(`${current.chat}\n\n${current.practice}`);
  expect(current.chat).toContain("先に伝えないで");
  expect(current.practice).toContain("一問ずつ");
  expect(current.practice).toContain("短いヒントを一度だけ");
  expect(current.practice).toContain("答えを求められたら、すぐにお手本");
  o.app.close();
});

test("a plan that fails to generate keeps the analysis and the last plan, and can be made again alone", async () => {
  let broken = false;
  const o = open({
    writePracticePlan: (themes) => {
      if (broken) throw new Error("plan writer is down");
      return templatePracticePlan(themes);
    },
  });
  await twoDays(o);
  const before = o.app.study.getPracticePlan().current;
  broken = true;

  await study(o, "2026-12-18", [{ word: "might", outcome: "mistaken" }]);

  expect(o.app.study.getHistory()[0]!.analysisRun?.status).toBe("succeeded");
  expect(o.app.study.getPracticePlan()).toMatchObject({
    current: before,
    error: "plan writer is down",
  });
  broken = false;
  const again = o.app.study.generatePracticePlan();
  expect(again.themes.map((t) => t.pattern)).toEqual([ask, "might"]);
  expect(o.app.study.getPracticePlan()).toMatchObject({ current: { id: again.id }, error: null });
  o.app.close();
});

test("GPT-Live hears nothing of the targets until 練習に移る, which hands over the plan's practice", async () => {
  const o = open();
  await twoDays(o);
  const { current } = o.app.study.getPracticePlan();
  o.at("2026-12-18");
  const next = o.app.study.start();
  await o.app.conversation.connect(next.id, "offer");

  expect(o.sessions.at(-1)!.instructions).not.toContain(ask);

  expect(o.app.study.startPractice(next.id)).toBe(current.practice);
  expect(o.app.study.getHistory()[0]).toMatchObject({ id: next.id, practicePlanId: current.id });
  o.app.close();
});

test("with nothing to practice yet, 練習に移る has nothing to send", () => {
  const o = open();
  const first = o.app.study.start();
  expect(o.app.study.startPractice(first.id)).toBeNull();
  o.app.close();
});

test("a review result reaches the plan, beside the learner's edit rather than over it", async () => {
  const o = open();
  await study(o, "2026-12-17", [{ word: ask, outcome: "noEnglish" }]);
  o.app.study.editPracticePlan({ chat: "Mine.", practice: null });
  const [item] = o.app.knowledge.search({});

  o.app.study.review(item!.id, "again");

  const { current, proposal } = o.app.study.getPracticePlan();
  expect(current.chat).toBe("Mine.");
  expect(proposal?.themes.map((t) => t.reason)).toEqual(["復習で「もう一度」を選んだ"]);
  o.app.close();
});

test("a retracted correction takes its stumbles out of the plan", async () => {
  const o = open();
  const wrong = "I asked to my neighbor for help.";
  const findings = (input: AnalysisInput): AnalysisResult => {
    const known = o.app.knowledge.search({})[0];
    const sources = [block(input, wrong)];
    return {
      usages: [
        {
          key: "ask",
          pattern: ask,
          meaning: "頼む",
          ...(known && { existingUsageId: known.usages[0]!.id }),
        },
      ],
      knowledge: [
        {
          ...(known && { existingItemId: known.id }),
          kind: "example",
          headword: "I asked my neighbor for help.",
          meaning: "助けを求めた",
          examples: [],
          correction: { original: wrong, corrected: "I asked my neighbor for help.", reason: "r" },
          usageKeys: ["ask"],
          sources,
        },
      ],
      observations: [{ usageKey: "ask", outcome: "mistaken", support: "none", sources }],
    };
  };
  await o.day("2026-12-16", { note: [wrong] }, findings);
  await o.day("2026-12-17", { note: [wrong] }, findings);
  expect(o.app.study.getPracticePlan().current.themes).toHaveLength(1);
  const [item] = o.app.knowledge.search({});

  o.app.study.retractCorrection(item!.id, item!.corrections[0]!);

  expect(o.app.study.getPracticePlan().current.themes).toEqual([]);
  o.app.close();
});

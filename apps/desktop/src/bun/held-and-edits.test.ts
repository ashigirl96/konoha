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
    public look: (
      input: AnalysisInput,
      lookup: LearningLookup,
    ) => AnalysisResult | Promise<AnalysisResult>,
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

test("an unsettled fragment and a line the note contradicts are held with their original text, and the rest is filed", async () => {
  const analyzer = new LookingAnalyzer((input) => ({
    knowledge: [
      {
        kind: "word",
        headword: "distinguish",
        meaning: "区別する",
        examples: [],
        sources: [written(input, "distinguish = 区別する")],
      },
    ],
    held: [
      { excerpt: "bank", reason: "meaning_unsettled", sources: [written(input, "bank って？")] },
      {
        excerpt: "I'm working at bank",
        reason: "transcript_note_mismatch",
        sources: [
          said(input, "I'm walking at bank."),
          written(input, "I'm working at a bank って言った"),
        ],
      },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [["me", "I'm walking at bank."]]);
  app.study.saveNote(
    study.id,
    "bank って？\ndistinguish = 区別する\nI'm working at a bank って言った",
  );
  app.study.finish(study.id);
  await app.study.idle();
  const held = heldOf(app, study.id);
  const library = app.knowledge.search({});
  app.close();

  expect(held.map((h) => [h.reason, h.sources.map((s) => s.excerpt)])).toEqual([
    ["meaning_unsettled", ["bank って？"]],
    ["transcript_note_mismatch", ["I'm walking at bank.", "I'm working at a bank って言った"]],
  ]);
  expect(library.map((i) => i.headword)).toEqual(["distinguish"]);
});

test("held fragments are analyzed again with the note added since, and settle once that succeeds", async () => {
  const analyzer = new LookingAnalyzer((input) => ({
    knowledge: [],
    held: [
      { excerpt: "bank", reason: "meaning_unsettled", sources: [written(input, "bank って？")] },
    ],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [["me", "I went to the bank."]]);
  app.study.saveNote(study.id, "bank って？");
  app.study.finish(study.id);
  await app.study.idle();

  app.study.saveNote(study.id, "bank って？\n川の土手のこと");
  analyzer.look = (input) => {
    if (input.noteBlocks.length < 2) throw new Error("the note added since is missing");
    return {
      knowledge: [
        {
          kind: "word",
          headword: "bank",
          meaning: "土手",
          examples: [],
          sources: [written(input, "bank って？"), written(input, "川の土手のこと")],
        },
      ],
    };
  };
  analyzer.inputs = [];
  app.study.reanalyzeHeld(study.id);
  await app.study.idle();
  const input = analyzer.inputs[0]!;
  const held = heldOf(app, study.id);
  const [bank] = app.knowledge.search({ query: "bank" });
  const nothingLeft = app.study.reanalyzeHeld(study.id);
  app.close();

  expect(input.noteBlocks.map((b) => b.text)).toEqual(["bank って？", "川の土手のこと"]);
  expect(input.utterances).toEqual([]);
  expect(held).toEqual([]);
  expect(bank!.meaning).toBe("土手");
  expect(nothingLeft).toBeNull();
});

test("a held re-analysis that fails keeps the fragments held, and its retry still covers them", async () => {
  const analyzer = new LookingAnalyzer((input) => ({
    knowledge: [],
    held: [{ excerpt: "bank", reason: "meaning_unsettled", sources: [said(input, "bank?")] }],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [["me", "bank?"]]);
  app.study.finish(study.id);
  await app.study.idle();

  analyzer.look = () => {
    throw new Error("offline");
  };
  const failed = app.study.reanalyzeHeld(study.id)!;
  await app.study.idle();
  const stillHeld = heldOf(app, study.id).length;
  analyzer.look = () => ({ knowledge: [] });
  analyzer.inputs = [];
  app.study.retry(failed.id);
  await app.study.idle();
  const retried = analyzer.inputs[0]!;
  const held = heldOf(app, study.id);
  app.close();

  expect(stillHeld).toBe(1);
  expect(retried.utterances.map((u) => u.text)).toEqual(["bank?"]);
  expect(held).toEqual([]);
});

// The phrase "kind of", filed again whenever the learner writes a line with it.
const kindOf = (meaning: string, extra: object = {}) =>
  new LookingAnalyzer((input, lookup) => {
    const [known] = lookup.searchKnowledge("kind of");
    return {
      usages: [
        {
          key: "kind of",
          pattern: "kind of",
          meaning: "ちょっと",
          ...(known && { existingUsageId: known.usages[0]!.id }),
        },
      ],
      knowledge: input.noteBlocks.map((b) => ({
        ...(known && { existingItemId: known.id }),
        kind: "phrase" as const,
        headword: "kind of",
        meaning,
        examples: [b.text],
        usageKeys: ["kind of"],
        sources: [{ type: "note" as const, blockId: b.id }],
        ...extra,
      })),
      observations: input.noteBlocks.map((b) => ({
        usageKey: "kind of",
        outcome: "used" as const,
        support: "none" as const,
        sources: [{ type: "note" as const, blockId: b.id }],
      })),
    };
  });

test("fields the learner edited, even mid-analysis, survive re-analysis while new sources keep coming", async () => {
  let analyzer = kindOf("ちょっと");
  const app = open(analyzer);
  const study = app.study.start();
  app.study.saveNote(study.id, "It's kind of cold.");
  app.study.finish(study.id);
  await app.study.idle();
  const [item] = app.knowledge.search({});

  analyzer.look = async (input, lookup) => {
    const result = await kindOf("いくらか", {
      correction: { original: "kind of cold", corrected: "kinda cold", reason: "口語" },
    }).look(input, lookup);
    // The learner edits while Claude is still thinking.
    app.knowledge.edit(item!.id, { meaning: "なんとなく、ちょっと", corrections: [] });
    return result;
  };
  app.study.saveNote(study.id, "It's kind of cold.\nI'm kind of tired.");
  app.study.finish(study.id);
  await app.study.idle();
  const [after] = app.knowledge.search({});
  app.close();

  expect(after).toMatchObject({
    id: item!.id,
    meaning: "なんとなく、ちょっと",
    corrections: [],
    editedFields: ["meaning", "corrections"],
  });
  expect(after!.sources.map((s) => s.excerpt)).toEqual([
    "It's kind of cold.",
    "I'm kind of tired.",
  ]);
});

test("a field set back to automatic follows the next analysis again", async () => {
  const analyzer = kindOf("ちょっと");
  const app = open(analyzer);
  const study = app.study.start();
  app.study.saveNote(study.id, "It's kind of cold.");
  app.study.finish(study.id);
  await app.study.idle();
  const [item] = app.knowledge.search({});
  app.knowledge.edit(item!.id, { meaning: "なんとなく" });
  app.knowledge.unprotect(item!.id, "meaning");

  analyzer.look = kindOf("いくらか、ちょっと").look;
  app.study.saveNote(study.id, "It's kind of cold.\nI'm kind of tired.");
  app.study.finish(study.id);
  await app.study.idle();
  const [after] = app.knowledge.search({});
  app.close();

  expect(after).toMatchObject({ meaning: "いくらか、ちょっと", editedFields: [] });
});

test("changing an item's kind keeps its sources and the usage's history", async () => {
  const app = open(kindOf("ちょっと"));
  const study = app.study.start();
  app.study.saveNote(study.id, "It's kind of cold.");
  app.study.finish(study.id);
  await app.study.idle();
  const [item] = app.knowledge.search({ kind: "phrase" });
  const usageId = item!.usages[0]!.id;
  const before = app.learner.history(usageId);

  app.knowledge.edit(item!.id, { kind: "word" });
  const [moved] = app.knowledge.search({ kind: "word" });
  const phrases = app.knowledge.search({ kind: "phrase" });
  const after = app.learner.history(usageId);
  app.close();

  expect(moved).toMatchObject({ id: item!.id, kind: "word", sources: item!.sources });
  expect(phrases).toEqual([]);
  expect(after).toEqual(before);
});

// The learner wrote down a line with "ask to"; the analysis calls it a mistake every time.
const askTo = () =>
  new LookingAnalyzer((input, lookup) => {
    const [known] = lookup.searchKnowledge("I asked my neighbor for help.");
    const sources = input.noteBlocks.map((b) => ({ type: "note" as const, blockId: b.id }));
    return {
      usages: [{ key: "ask", ...ask, ...(known && { existingUsageId: known.usages[0]!.id }) }],
      knowledge: [
        {
          ...(known && { existingItemId: known.id }),
          kind: "example",
          headword: "I asked my neighbor for help.",
          meaning: "隣の人に助けを求めた",
          examples: [],
          correction: {
            original: "I asked to my neighbor for help.",
            corrected: "I asked my neighbor for help.",
            reason: "頼む相手は ask の直後に置く",
          },
          usageKeys: ["ask"],
          sources,
        },
      ],
      observations: [{ usageKey: "ask", outcome: "mistaken", support: "none", sources }],
    };
  });

test("a retracted correction leaves the mistakes, the counts and later re-analysis", async () => {
  const app = open(askTo());
  const study = app.study.start();
  app.study.saveNote(study.id, "I asked to my neighbor for help.");
  app.study.finish(study.id);
  await app.study.idle();
  const [item] = app.knowledge.search({});
  const usageId = item!.usages[0]!.id;

  app.study.retractCorrection(item!.id, item!.corrections[0]!);
  const retracted = {
    item: app.knowledge.get(item!.id)!.corrections,
    mistakes: app.learner.recentMistakes({ since: study.date, until: study.date }),
    stumbles: app.learner.state(usageId).stumbles,
  };
  app.study.saveNote(study.id, "I asked to my neighbor for help!");
  app.study.finish(study.id);
  await app.study.idle();
  const [again] = app.knowledge.search({});
  const mistakes = app.learner.recentMistakes({ since: study.date, until: study.date });
  const state = app.learner.state(usageId);
  app.close();

  expect(retracted).toEqual({ item: [], mistakes: [], stumbles: 0 });
  expect(again!.corrections).toEqual([]);
  expect(again!.sources.map((s) => s.excerpt)).toEqual(["I asked to my neighbor for help!"]);
  expect(mistakes).toEqual([]);
  expect(state.stumbles).toBe(0);
});

test("a retracted judgment leaves the usage's history, proficiency and later re-analysis", async () => {
  const app = open(askTo());
  const study = app.study.start();
  app.study.saveNote(study.id, "I asked to my neighbor for help.");
  app.study.finish(study.id);
  await app.study.idle();
  const [item] = app.knowledge.search({});
  const usageId = item!.usages[0]!.id;
  const [judgment] = app.learner.history(usageId);
  const practicing = app.learner.board().map((s) => [s.usageId, s.status]);

  app.learner.retract(judgment!.id);
  const board = app.learner.board();
  app.study.saveNote(study.id, "I asked to my neighbor for help!");
  app.study.finish(study.id);
  await app.study.idle();
  const history = app.learner.history(usageId);
  const state = app.learner.state(usageId);
  const mistakes = app.learner.recentMistakes({ since: study.date, until: study.date });
  app.close();

  expect(practicing).toEqual([[usageId, "practicing"]]);
  expect(board).toEqual([]);
  expect(history).toEqual([]);
  expect(state).toMatchObject({ stumbles: 0, proficiency: null });
  expect(mistakes).toEqual([]);
});

test("unstarring an analyzed line reviews just the exchange around it, dropping only the star", async () => {
  const slip = "I asked to my neighbor for help.";
  const fixed = "I asked my neighbor for help.";
  // Cites only what it was given, as a real analyzer would.
  const analyzer = new LookingAnalyzer((input, lookup) => {
    const has = (text: string) => input.utterances.some((u) => u.text === text);
    const [known] = lookup.searchKnowledge(fixed);
    const note = input.noteBlocks.map((b) => ({ type: "note" as const, blockId: b.id }));
    return {
      usages: [{ key: "ask", ...ask, ...(known && { existingUsageId: known.usages[0]!.id }) }],
      knowledge: has(slip)
        ? [
            {
              ...(known && { existingItemId: known.id }),
              kind: "example",
              headword: fixed,
              meaning: "隣の人に助けを求めた",
              examples: [],
              usageKeys: ["ask"],
              sources: [said(input, slip)],
            },
          ]
        : [],
      observations: [
        ...(has(slip)
          ? [
              {
                usageKey: "ask",
                outcome: "mistaken" as const,
                support: "none" as const,
                sources: [said(input, slip), ...note],
              },
            ]
          : []),
        ...(has(fixed)
          ? [
              {
                usageKey: "ask",
                outcome: "used" as const,
                support: "hint" as const,
                retryOf: 0,
                sources: [said(input, fixed)],
              },
            ]
          : []),
      ],
    };
  });
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [
    ["gpt", "You couldn't move the sofa on your own. What did you do?"],
    ["me", slip],
    ["gpt", "Try that again. Do you need to after asked?"],
    ["me", fixed],
    ["gpt", "Perfect."],
  ]);
  const line = app.conversation.get(study.id)!.utterances.find((u) => u.text === slip)!;
  const notYetAnalyzed = app.study.setBookmark(line.id, true);
  app.study.saveNote(study.id, "ask to って言っちゃった");
  app.study.finish(study.id);
  await app.study.idle();
  const [item] = app.knowledge.search({});
  const usageId = item!.usages[0]!.id;
  app.knowledge.edit(item!.id, { meaning: "助けを頼んだ" });

  analyzer.inputs = [];
  const review = app.study.setBookmark(line.id, false);
  await app.study.idle();
  const reviewed = analyzer.inputs.map((i) => [i.utterances.map((u) => u.text), i.noteBlocks]);
  const history = app.learner.history(usageId);
  const state = app.learner.state(usageId);
  const after = app.knowledge.get(item!.id);
  app.close();

  expect(notYetAnalyzed).toBeNull();
  expect(review).toMatchObject({ status: "pending" });
  expect(reviewed).toEqual([
    [
      [
        "You couldn't move the sofa on your own. What did you do?",
        slip,
        "Try that again. Do you need to after asked?",
      ],
      [],
    ],
  ]);
  expect(
    history.map((o) => [
      o.label,
      o.sources.map((s) => ("blockId" in s ? "note" : s.bookmarkId ? "star" : "said")),
    ]),
  ).toEqual([
    ["誤った形で言った", ["note", "said"]],
    ["ヒントで言い直せた", ["said"]],
  ]);
  expect(state.stumbles).toBe(1);
  expect(after).toMatchObject({ meaning: "助けを頼んだ", sources: item!.sources });
});

test("deleting a conversation also deletes the held fragments quoting it", async () => {
  const analyzer = new LookingAnalyzer((input) => ({
    knowledge: [],
    held: [{ excerpt: "bank?", reason: "meaning_unsettled", sources: [said(input, "bank?")] }],
  }));
  const app = open(analyzer);
  const study = app.study.start();
  await talk(app, study.id, [["me", "bank?"]]);
  app.study.finish(study.id);
  await app.study.idle();
  const before = heldOf(app, study.id).length;

  app.study.delete({ type: "conversation", sessionId: study.id });
  const after = heldOf(app, study.id);
  app.close();

  expect(before).toBe(1);
  expect(after).toEqual([]);
});

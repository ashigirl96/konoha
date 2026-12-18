import { expect, test } from "bun:test";

import { type LearningObservation, labelOf, stateOf } from "./contract";

let n = 0;
const seen = (o: Partial<LearningObservation>): LearningObservation => ({
  id: `o${++n}`,
  date: "2026-12-18",
  sessionId: "s1",
  usageId: "might",
  section: "chat",
  outcome: "used",
  support: "none",
  retryOfId: null,
  intent: null,
  scene: null,
  sources: [],
  ...o,
});

test("with no evidence the proficiency stays undetermined", () => {
  expect(stateOf([])).toMatchObject({ proficiency: null, spontaneousUses: 0, stumbles: 0 });
  expect(stateOf([seen({ outcome: "alternative" })]).proficiency).toBeNull();
});

test("each of the four stages needs its own kind of evidence", () => {
  const stage = (o: Partial<LearningObservation>) => stateOf([seen(o)]).proficiency;

  expect([
    stage({ outcome: "understood" }),
    stage({ support: "cue" }),
    stage({ support: "guided" }),
    stage({ section: "practice" }),
    stage({ support: "none" }),
  ]).toEqual(["understand", "reproduce", "guided", "guided", "spontaneous"]);
});

test("repeating a model answer right after it is kept as repetition and never counts as spontaneous", () => {
  const repeated = seen({ support: "repetition" });

  expect(labelOf(repeated)).toBe("お手本を復唱した");
  expect(stateOf([repeated])).toMatchObject({ proficiency: null, spontaneousUses: 0 });
});

test("a chat answer to a question that already held the expression is guided, not spontaneous", () => {
  expect(stateOf([seen({ support: "guided" })])).toMatchObject({
    proficiency: "guided",
    spontaneousUses: 0,
  });
});

test("a retry after a hint and a self-correction are told apart, and neither is spontaneous", () => {
  const first = seen({ outcome: "mistaken" });
  const afterHint = seen({ support: "hint", retryOfId: first.id });
  const byThemselves = seen({ support: "none", retryOfId: first.id });

  expect([first, afterHint, byThemselves].map(labelOf)).toEqual([
    "誤った形で言った",
    "ヒントで言い直せた",
    "自分で言い直せた",
  ]);
  expect(stateOf([first, afterHint, byThemselves])).toMatchObject({
    spontaneousUses: 0,
    stumbles: 1,
  });
});

test("saying it ten times in practice leaves the chat share at 3 of 4", () => {
  const chat = [
    seen({}),
    seen({ date: "2026-12-19" }),
    seen({ date: "2026-12-20" }),
    // Said maybe instead: conveyed naturally, so not a stumble.
    seen({ outcome: "alternative" }),
  ];
  const drills = Array.from({ length: 10 }, () => seen({ section: "practice" }));

  expect(stateOf(chat)).toMatchObject({ chat: { occasions: 4, used: 3 }, stumbles: 0 });
  expect(stateOf([...chat, ...drills])).toMatchObject({
    chat: { occasions: 4, used: 3 },
    practiceUses: 10,
    spontaneousUses: 3,
    lastSpontaneousOn: "2026-12-20",
    stumbles: 0,
  });
});

test("days it came up, chat uses and practice drills are counted apart", () => {
  const history = [
    seen({ date: "2026-12-18", section: null, outcome: "mistaken" }),
    seen({ date: "2026-12-18", section: "practice" }),
    seen({ date: "2026-12-18", section: "practice" }),
    seen({ date: "2026-12-18", section: "practice" }),
    seen({ date: "2026-12-21" }),
  ];

  expect(stateOf(history)).toMatchObject({
    days: 2,
    chat: { used: 1 },
    practiceUses: 3,
  });
});

import { expect, test } from "bun:test";

import type { AnalysisResult } from "../src/contract";
import { type Check, judge } from "./judge";

const result: AnalysisResult = {
  usages: [
    {
      key: "ask",
      existingUsageId: "usage-ask",
      pattern: "ask someone for something",
      meaning: "頼む",
    },
  ],
  observations: [
    {
      usageKey: "ask",
      outcome: "mistaken",
      support: "none",
      sources: [{ type: "utterance", utteranceId: "u1" }],
    },
    {
      usageKey: "ask",
      outcome: "used",
      support: "hint",
      retryOf: 0,
      sources: [{ type: "utterance", utteranceId: "u3" }],
    },
    { outcome: "used", support: "repetition", sources: [{ type: "utterance", utteranceId: "u5" }] },
    { outcome: "used", support: "none", sources: [{ type: "utterance", utteranceId: "u7" }] },
  ],
  knowledge: [
    {
      existingItemId: "k-ask",
      kind: "example",
      headword: "I asked my neighbor for help.",
      meaning: "隣の人に助けを求めた",
      examples: [],
      correction: {
        original: "I asked to my neighbor for help.",
        corrected: "I asked my neighbor for help.",
        reason: "ask の直後に相手を置く",
      },
      sources: [
        { type: "note", blockId: "b1" },
        { type: "note", blockId: "b2" },
      ],
    },
  ],
};

test("each expected judgment is checked against what the analysis returned", () => {
  const checks: Check[] = [
    {
      correction: {
        original: "I asked to my neighbor for help.",
        corrected: "asked my neighbor for help",
      },
    },
    { correction: { original: "I asked to him.", corrected: "asked him" } },
    { corrections: 1 },
    { corrections: 0 },
    { existingItemId: "k-ask" },
    { existingItemId: "k-other" },
    { cites: ["b1", "b2"] },
    { cites: ["b1", "u9"] },
    { needs: "bookmarks" },
    { existingUsageId: "usage-ask" },
    { existingUsageId: "usage-other" },
    { stumbles: 1 },
    { stumbles: 0 },
    { spontaneous: 1 },
    { spontaneous: 2 },
    { observed: { cites: "u3", outcome: "used", support: "hint", retry: true } },
    { observed: { cites: "u3", support: "none" } },
    { observed: { cites: "u5", support: "repetition" } },
    { observed: { cites: "u7", retry: true } },
  ];
  const verdicts = checks.map((check) => judge(check, result));

  expect(verdicts).toEqual([
    "pass",
    "fail",
    "pass",
    "fail",
    "pass",
    "fail",
    "pass",
    "fail",
    "unchecked",
    "pass",
    "fail",
    "pass",
    "fail",
    "pass",
    "fail",
    "pass",
    "fail",
    "pass",
    "fail",
  ]);
});

import { expect, test } from "bun:test";

import type { AnalysisResult } from "../src/contract";
import { judge } from "./judge";

const result: AnalysisResult = {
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
  const verdicts = [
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
    { needs: "Learning Observations" },
  ].map((check) => judge(check, result));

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
  ]);
});

// Real-model eval. It calls Claude and is billed, so run it by hand: see evals/README.md.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { Glob } from "bun";

import type { AnalysisInput, KnownItem, LearningLookup, PreviousSession } from "../src/contract";
import { ANALYSIS_PROMPT_VERSION } from "../src/prompt";
import { ClaudeAnalyzer } from "../src/server";
import { type Check, judge } from "./judge";

type Fixture = {
  area: string;
  situation: string;
  expected: string;
  input: AnalysisInput;
  past: { knowledge: KnownItem[]; previousSessions: PreviousSession[] };
  checks: Check[];
};

const only = process.argv.slice(2);
const files = (await Array.fromAsync(new Glob("fixtures/*.json").scan(import.meta.dir)))
  .sort()
  .filter((f) => only.length === 0 || only.some((name) => f.includes(name)));

let model = process.env.KOTOHA_EVAL_MODEL;
// claude keeps session files here; they hold the fixtures' text, so they go when the run ends.
const configDir = mkdtempSync(join(tmpdir(), "kotoha-eval-"));
const analyzer = new ClaudeAnalyzer({
  secrets: { get: async (key) => process.env.ANTHROPIC_API_KEY ?? (await Bun.secrets.get(key)) },
  configDir,
  model,
  onMessage: (m) => {
    if (m.type === "system" && m.subtype === "init") model = m.model;
  },
});

const pastLookup = ({ knowledge, previousSessions }: Fixture["past"]): LearningLookup => ({
  searchKnowledge: (query) =>
    knowledge.filter((k) =>
      [k.headword, k.meaning].some((t) => t.toLowerCase().includes(query.toLowerCase())),
    ),
  getKnowledge: (id) => knowledge.find((k) => k.id === id) ?? null,
  getLearningHistory: () => [],
  getRecentMistakes: () => [],
  getPreviousSessions: () => previousSessions,
});

const cases = [];
for (const file of files) {
  const fixture: Fixture = await Bun.file(join(import.meta.dir, file)).json();
  const { area, situation, expected, checks } = fixture;
  const actual = await analyzer
    .analyze(fixture.input, pastLookup(fixture.past))
    .catch((e: unknown) => ({ error: String(e) }));
  const verdicts = checks.map((check) => ({
    check,
    verdict: "error" in actual ? ("fail" as const) : judge(check, actual),
  }));
  cases.push({ name: basename(file, ".json"), area, situation, expected, verdicts, actual });
  console.log(`${basename(file)}: ${verdicts.map((v) => v.verdict).join(", ")}`);
}

rmSync(configDir, { recursive: true, force: true });

const all = cases.flatMap((c) => c.verdicts);
const report = {
  ranAt: new Date().toISOString(),
  model: model ?? "(SDK default)",
  promptVersion: ANALYSIS_PROMPT_VERSION,
  passed: all.filter((v) => v.verdict === "pass").length,
  failed: all.filter((v) => v.verdict === "fail").length,
  unchecked: all.filter((v) => v.verdict === "unchecked").length,
  cases,
};
const resultsDir = join(import.meta.dir, "results");
mkdirSync(resultsDir, { recursive: true });
const out = join(resultsDir, `${report.ranAt.replaceAll(":", "-")}.json`);
await Bun.write(out, JSON.stringify(report, null, 2) + "\n");
console.log(
  `model ${report.model}, prompt ${report.promptVersion}: ${report.passed} pass, ${report.failed} fail, ${report.unchecked} unchecked → ${out}`,
);

import type { AnalysisResult } from "../src/contract";

export type Check =
  | { correction: { original: string; corrected: string } }
  | { corrections: number }
  | { existingItemId: string }
  | { cites: string[] }
  // An expectation the current result shape can't express yet; kept so the case stays complete.
  | { needs: string };

export type Verdict = "pass" | "fail" | "unchecked";

export function judge(check: Check, { knowledge }: AnalysisResult): Verdict {
  const verdict = (ok: boolean): Verdict => (ok ? "pass" : "fail");
  if ("correction" in check)
    return verdict(
      knowledge.some(
        (f) =>
          f.correction?.original === check.correction.original &&
          f.correction.corrected.includes(check.correction.corrected),
      ),
    );
  if ("corrections" in check)
    return verdict(knowledge.filter((f) => f.correction).length === check.corrections);
  if ("existingItemId" in check)
    return verdict(knowledge.some((f) => f.existingItemId === check.existingItemId));
  if ("cites" in check) {
    const cited = new Set(knowledge.flatMap((f) => f.sources.flatMap((s) => Object.values(s))));
    return verdict(check.cites.every((id) => cited.has(id)));
  }
  return "unchecked";
}

import type { AnalysisResult, Outcome, Source, Support } from "../src/contract";

export type Check =
  | { correction: { original: string; corrected: string } }
  | { corrections: number }
  | { existingItemId: string }
  | { existingUsageId: string }
  | { cites: string[] }
  // Mistakes and "no English came out", counted once per event.
  | { stumbles: number }
  // Used with no help and not as a retry; the eval inputs have no practice section, so all is chat.
  | { spontaneous: number }
  | { observed: { cites: string; outcome?: Outcome; support?: Support; retry?: boolean } }
  // An expectation the current result shape can't express yet; kept so the case stays complete.
  | { needs: string };

export type Verdict = "pass" | "fail" | "unchecked";

const ids = (sources: Source[]) => sources.flatMap((s) => Object.values(s));

export function judge(
  check: Check,
  { knowledge, usages = [], observations = [] }: AnalysisResult,
): Verdict {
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
  if ("existingUsageId" in check)
    return verdict(usages.some((u) => u.existingUsageId === check.existingUsageId));
  if ("cites" in check) {
    const cited = new Set(knowledge.flatMap((f) => ids(f.sources)));
    return verdict(check.cites.every((id) => cited.has(id)));
  }
  if ("stumbles" in check)
    return verdict(
      observations.filter((o) => o.outcome === "mistaken" || o.outcome === "noEnglish").length ===
        check.stumbles,
    );
  if ("spontaneous" in check)
    return verdict(
      observations.filter(
        (o) => o.outcome === "used" && o.support === "none" && o.retryOf === undefined,
      ).length === check.spontaneous,
    );
  if ("observed" in check) {
    const { cites, outcome, support, retry } = check.observed;
    return verdict(
      observations.some(
        (o) =>
          ids(o.sources).includes(cites) &&
          (outcome === undefined || o.outcome === outcome) &&
          (support === undefined || o.support === support) &&
          (retry === undefined || (o.retryOf !== undefined) === retry),
      ),
    );
  }
  return "unchecked";
}

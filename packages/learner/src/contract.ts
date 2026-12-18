import type { KnowledgeSource } from "@kotoha/knowledge/contract";

export type Section = "chat" | "practice";
export type Outcome = "used" | "mistaken" | "noEnglish" | "understood" | "alternative";
// How much help came right before: none, a question that set up the expression, a hint, the
// meaning or scene given in Japanese, or a model answer said just before (repetition).
export type Support = "none" | "guided" | "hint" | "cue" | "repetition";
export type Proficiency = "understand" | "reproduce" | "guided" | "spontaneous";
// A candidate waits for a free practice slot; a usage with no stumble yet has no status.
export type UsageStatus = "practicing" | "candidate" | "mastered";

// What the learner said of their own answer in review; it never counts as use.
export type SelfAssessment = "said" | "again";

export const practiceLimit = 10;

// What a merge moved off a usage, so undoing it can give exactly that back.
export type UsageMove = {
  observationIds: string[];
  // Each review that named the usage, with the usages it named before.
  reviews: { id: string; usageIds: string[] }[];
  // The status the learner had chosen for it.
  status: UsageStatus | null;
};

// A practicing usage chosen for the next conversation, with why and the days that showed it.
export type PlanCandidate = {
  usageId: string;
  scene: string | null;
  reason: string;
  dates: string[];
};

export type LearningObservation = {
  id: string;
  date: string;
  sessionId: string;
  usageId: string | null;
  // Null when only a note backs it, so it happened outside the conversation.
  section: Section | null;
  outcome: Outcome;
  support: Support;
  retryOfId: string | null;
  intent: string | null;
  scene: string | null;
  sources: KnowledgeSource[];
};

export type NewObservation = Omit<LearningObservation, "id" | "retryOfId"> & {
  // Index of the earlier observation in the same batch that this one says again.
  retryOf?: number;
};

export type LabeledObservation = LearningObservation & { label: string };

export type LearnerState = {
  // The highest stage the history shows; null until there is evidence.
  proficiency: Proficiency | null;
  spontaneousUses: number;
  lastSpontaneousOn: string | null;
  stumbles: number;
  // Chat and practice are counted apart so drilling never changes how often chat uses it.
  chat: { occasions: number; used: number };
  practiceUses: number;
  // Days it came up in notes or conversations, whatever happened.
  days: number;
  status: UsageStatus | null;
  // The learner chose the status, so recomputing from history leaves it alone.
  byLearner: boolean;
  selfAssessment: SelfAssessment | null;
};

const stages: Proficiency[] = ["understand", "reproduce", "guided", "spontaneous"];

export function proficiencyOf(o: Omit<LearningObservation, "id">): Proficiency | null {
  if (o.outcome === "understood") return "understand";
  if (o.outcome !== "used" || o.support === "repetition" || o.section === null) return null;
  if (o.support === "cue") return "reproduce";
  if (o.support === "none" && o.section === "chat" && o.retryOfId === null) return "spontaneous";
  return "guided";
}

export function stateOf(
  history: LearningObservation[],
): Omit<LearnerState, "status" | "byLearner" | "selfAssessment"> {
  const levels = history.map(proficiencyOf);
  const spontaneous = history.filter((_, i) => levels[i] === "spontaneous");
  const inChat = history.filter(
    (o) => o.section === "chat" && o.support !== "repetition" && o.outcome !== "understood",
  );
  return {
    proficiency: stages.findLast((s) => levels.includes(s)) ?? null,
    spontaneousUses: spontaneous.length,
    lastSpontaneousOn: spontaneous.at(-1)?.date ?? null,
    stumbles: history.filter(isStumble).length,
    chat: { occasions: inChat.length, used: inChat.filter((o) => o.outcome === "used").length },
    practiceUses: history.filter((o) => o.section === "practice" && o.outcome === "used").length,
    days: new Set(history.map((o) => o.date)).size,
  };
}

export const isStumble = (o: LearningObservation) =>
  o.outcome === "mistaken" || o.outcome === "noEnglish";

// Used unprompted on two different days in different scenes since the last stumble; a stumble
// starts the count over but leaves the earlier successes in the history.
export function isMastered(history: LearningObservation[]): boolean {
  const uses = history
    .slice(history.findLastIndex(isStumble) + 1)
    .filter((o) => proficiencyOf(o) === "spontaneous");
  return uses.some((a) => uses.some((b) => a.date !== b.date && a.scene !== b.scene));
}

export function labelOf(o: LearningObservation): string {
  if (o.outcome !== "used")
    return {
      mistaken: "誤った形で言った",
      noEnglish: "英語が出てこなかった",
      understood: "意味を説明できた",
      alternative: "別の言い方で伝えた",
    }[o.outcome];
  if (o.retryOfId !== null)
    return o.support === "none"
      ? "自分で言い直せた"
      : o.support === "hint"
        ? "ヒントで言い直せた"
        : "言い直せた";
  if (proficiencyOf(o) === "spontaneous") return "自分から使えた";
  return {
    none: o.section === "practice" ? "練習で使えた" : "メモに書けた",
    guided: "質問に導かれて使えた",
    hint: "ヒントを受けて使えた",
    cue: "日本語の意味から言えた",
    repetition: "お手本を復唱した",
  }[o.support];
}

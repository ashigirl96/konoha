import type { KnowledgeSource, Usage } from "@kotoha/knowledge/contract";
import { useEffect, useState } from "react";

import type { LabeledObservation, LearnerState, Proficiency } from "./contract";

export type UsageHistoryApi = {
  history(usageId: string): Promise<{ state: LearnerState; observations: LabeledObservation[] }>;
};

const stageLabel: Record<Proficiency, string> = {
  understand: "理解できる",
  reproduce: "再現できる",
  guided: "誘導があれば会話で使える",
  spontaneous: "自発的に使える",
};

// When, in what scene and with what help the learner used one usage, with what they actually said.
export function UsageHistory({
  api,
  usage,
  onOpenSource,
}: {
  api: UsageHistoryApi;
  usage: Usage;
  onOpenSource(source: KnowledgeSource): void;
}) {
  const [history, setHistory] = useState<Awaited<ReturnType<UsageHistoryApi["history"]>>>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.history(usage.id).then(setHistory, (e: unknown) => setError(String(e)));
  }, [api, usage.id]);

  return (
    <section>
      <h1 className="text-2xl font-bold">{usage.pattern}</h1>
      <p className="mb-4 text-gray-700">{usage.meaning}</p>
      {error && <p className="text-red-600">{error}</p>}
      {history && (
        <>
          <p className="mb-4 text-sm">
            習熟度: {history.state.proficiency ? stageLabel[history.state.proficiency] : "未判定"}
            ・自発的に使えた {history.state.spontaneousUses}回・つまずき {history.state.stumbles}回
          </p>
          {history.observations.length === 0 && (
            <p className="text-sm text-gray-500">まだ記録はありません</p>
          )}
          <ul className="space-y-3">
            {history.observations.map((o) => (
              <li key={o.id} className="rounded-lg border border-gray-200 p-3 text-sm">
                <p>
                  <span className="mr-2 text-gray-600">{o.date}</span>
                  {o.scene && <span className="mr-2">{o.scene}で</span>}
                  <span className="font-semibold">{o.label}</span>
                </p>
                {o.sources.map((s) => (
                  <button
                    key={"blockId" in s ? s.blockId : (s.bookmarkId ?? s.utteranceId)}
                    type="button"
                    onClick={() => onOpenSource(s)}
                    className="block text-left text-indigo-700 hover:underline"
                  >
                    {"blockId" in s ? "メモ" : s.bookmarkId ? "星" : "発言"}: {s.excerpt}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

import type { KnowledgeItem, KnowledgeSource, Usage } from "@kotoha/knowledge/contract";
import { useCallback, useEffect, useState } from "react";

import {
  type LabeledObservation,
  type LearnerState,
  type Proficiency,
  type SelfAssessment,
  type UsageStatus,
  practiceLimit,
} from "./contract";

export type UsageHistoryApi = {
  history(usageId: string): Promise<{ state: LearnerState; observations: LabeledObservation[] }>;
  retract(observationId: string): Promise<void>;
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

  const load = useCallback(
    () => api.history(usage.id).then(setHistory, (e: unknown) => setError(String(e))),
    [api, usage.id],
  );
  useEffect(() => {
    load();
  }, [load]);
  const retract = (id: string) => api.retract(id).then(load, (e: unknown) => setError(String(e)));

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
          <Counts state={history.state} />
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
                  <button
                    type="button"
                    onClick={() => retract(o.id)}
                    className="ml-2 text-xs text-red-700 hover:underline"
                  >
                    この判定を取り消す
                  </button>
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

function Counts({ state }: { state: LearnerState }) {
  return (
    <p className="mb-4 text-sm text-gray-600">
      メモや記録に出た日 {state.days}日・雑談で使った {state.chat.used}回・練習で繰り返した{" "}
      {state.practiceUses}回
    </p>
  );
}

export type PracticeBoardApi = {
  board(): Promise<{ usage: Usage; state: LearnerState }[]>;
  setStatus(usageId: string, status: UsageStatus | null): Promise<void>;
};

const sections: { status: UsageStatus; title: string }[] = [
  { status: "practicing", title: "練習中" },
  { status: "candidate", title: "練習候補" },
  { status: "mastered", title: "定着済み" },
];

// The usages being practiced, waiting for a slot and mastered, with controls to move them by hand.
export function PracticeBoard({
  api,
  onOpenUsage,
}: {
  api: PracticeBoardApi;
  onOpenUsage(usage: Usage): void;
}) {
  const [board, setBoard] = useState<Awaited<ReturnType<PracticeBoardApi["board"]>>>();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    api.board().then(setBoard, (e: unknown) => setError(String(e)));
  }, [api, version]);

  const move = (usageId: string, status: UsageStatus | null) => {
    setError(undefined);
    api.setStatus(usageId, status).then(
      () => setVersion((v) => v + 1),
      (e: unknown) => setError(String(e)),
    );
  };

  return (
    <section>
      {error && <p className="mb-4 text-red-600">{error}</p>}
      {sections.map(({ status, title }) => {
        const entries = board?.filter((e) => e.state.status === status) ?? [];
        return (
          <div key={status} className="mb-8">
            <h2 className="mb-2 text-lg font-semibold">
              {title}
              {status === "practicing" && `（${entries.length}/${practiceLimit}）`}
            </h2>
            {board && entries.length === 0 && <p className="text-sm text-gray-500">ありません</p>}
            <ul className="space-y-3">
              {entries.map(({ usage, state }) => (
                <li key={usage.id} className="rounded-lg border border-gray-200 p-3 text-sm">
                  <button
                    type="button"
                    onClick={() => onOpenUsage(usage)}
                    className="text-left font-semibold text-indigo-700 hover:underline"
                  >
                    {usage.pattern}
                  </button>
                  <p className="text-gray-700">{usage.meaning}</p>
                  <Counts state={state} />
                  <div className="flex flex-wrap gap-2">
                    {sections
                      .filter((s) => s.status !== status)
                      .map((s) => (
                        <button
                          key={s.status}
                          type="button"
                          onClick={() => move(usage.id, s.status)}
                          className="rounded-full border px-3 text-xs hover:bg-gray-50"
                        >
                          {s.title}にする
                        </button>
                      ))}
                    {state.byLearner && (
                      <button
                        type="button"
                        onClick={() => move(usage.id, null)}
                        className="rounded-full border px-3 text-xs text-gray-600 hover:bg-gray-50"
                      >
                        自動に戻す
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

// One library item: the Japanese first, the English once the learner has tried to say it.
// Leaving before rating records nothing.
export function Review({
  item,
  onRate,
}: {
  item: KnowledgeItem;
  onRate(rating: SelfAssessment): Promise<void>;
}) {
  const [shown, setShown] = useState(false);
  const [rated, setRated] = useState<SelfAssessment>();
  const [error, setError] = useState<string>();

  const rate = (rating: SelfAssessment) =>
    onRate(rating).then(
      () => setRated(rating),
      (e: unknown) => setError(String(e)),
    );

  return (
    <section className="rounded-lg border border-gray-200 p-6">
      <p className="mb-1 text-xs text-gray-500">英語で言ってみてください</p>
      <p className="mb-6 text-xl">{item.meaning}</p>
      {!shown ? (
        <button
          type="button"
          onClick={() => setShown(true)}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-white"
        >
          答えを見る
        </button>
      ) : (
        <>
          <p className="text-2xl font-bold">{item.headword}</p>
          {item.examples.map((ex) => (
            <p key={ex} className="text-gray-600 italic">
              {ex}
            </p>
          ))}
          {item.corrections.map((c) => (
            <p key={`${c.original}→${c.corrected}`} className="mt-1 text-sm">
              <s className="text-gray-500">{c.original}</s> → {c.corrected}
              <span className="text-gray-600">（{c.reason}）</span>
            </p>
          ))}
          {error && <p className="mt-4 text-red-600">{error}</p>}
          {rated ? (
            <p className="mt-6 text-sm text-gray-600">
              「{rated === "said" ? "言えた" : "もう一度"}」を記録しました
            </p>
          ) : (
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => rate("said")}
                className="rounded-lg border border-green-600 px-4 py-2 text-green-700"
              >
                言えた
              </button>
              <button
                type="button"
                onClick={() => rate("again")}
                className="rounded-lg border border-amber-600 px-4 py-2 text-amber-700"
              >
                もう一度
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

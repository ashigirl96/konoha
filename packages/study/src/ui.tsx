import type { DailyNote } from "@kotoha/note/contract";
import { DailyNoteEditor } from "@kotoha/note/ui";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import type { AnalysisRun, StudyHistoryEntry, StudySession } from "./contract";

export type StudyApi = {
  start(): Promise<StudySession>;
  history(): Promise<StudyHistoryEntry[]>;
  openNote(sessionId: string): Promise<DailyNote>;
  saveNote(sessionId: string, text: string): Promise<DailyNote>;
  finish(sessionId: string): Promise<AnalysisRun | null>;
  retry(runId: string): Promise<AnalysisRun>;
};

const pollMs = 1000;
const isActive = (run: AnalysisRun | null) =>
  run?.status === "pending" || run?.status === "running";

export function TodayStudy({
  api,
  children,
}: {
  api: StudyApi;
  children?: (current: StudySession) => ReactNode;
}) {
  const [sessions, setSessions] = useState<StudyHistoryEntry[]>([]);
  const [error, setError] = useState<string>();
  const [nothingToAnalyze, setNothingToAnalyze] = useState(false);

  const onError = (e: unknown) => setError(String(e));
  const refresh = useCallback(
    () => api.history().then(setSessions, (e: unknown) => setError(String(e))),
    [api],
  );
  useEffect(() => {
    refresh();
  }, [refresh]);

  const current = sessions[0];
  // Keyed by ID alone: polling replaces the session objects, which must not reload the editor.
  const currentId = current?.id;
  const noteApi = useMemo(
    () =>
      currentId && {
        open: () => api.openNote(currentId),
        save: (text: string) => api.saveNote(currentId, text),
      },
    [api, currentId],
  );

  const inProgress = sessions.some((s) => isActive(s.analysisRun));
  useEffect(() => {
    if (!inProgress) return;
    const timer = setInterval(refresh, pollMs);
    return () => clearInterval(timer);
  }, [refresh, inProgress]);

  const start = () =>
    api.start().then(() => {
      setNothingToAnalyze(false);
      return refresh();
    }, onError);

  const finish = () =>
    current &&
    api.finish(current.id).then((run) => {
      setNothingToAnalyze(run === null);
      return refresh();
    }, onError);

  const retry = (runId: string) => api.retry(runId).then(refresh, onError);

  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="mb-6 text-2xl font-bold">今日の学習</h1>
      <button
        type="button"
        onClick={start}
        className="rounded-lg bg-indigo-600 px-5 py-2 font-medium text-white hover:bg-indigo-700"
      >
        学習を始める
      </button>
      {error && <p className="mt-4 text-red-600">{error}</p>}
      {current && children?.(current)}
      {current && noteApi && (
        <section className="mt-8">
          <h2 className="mb-2 text-lg font-semibold">メモ（{current.date}）</h2>
          <DailyNoteEditor key={current.id} api={noteApi} />
          <button
            type="button"
            onClick={finish}
            disabled={isActive(current.analysisRun)}
            className="mt-4 rounded-lg bg-gray-800 px-5 py-2 font-medium text-white hover:bg-gray-900 disabled:opacity-50"
          >
            学習を終える
          </button>
          {nothingToAnalyze ? (
            <p className="mt-2 text-sm text-gray-700" aria-live="polite">
              整理する新しい入力はありません
            </p>
          ) : (
            current.analysisRun && <AnalysisStatus run={current.analysisRun} onRetry={retry} live />
          )}
        </section>
      )}
      <h2 className="mt-8 mb-2 text-lg font-semibold">これまでの学習</h2>
      <ul className="space-y-1">
        {sessions.map((s) => (
          <li key={s.id} className="text-sm text-gray-700">
            {s.date}（{new Date(s.startedAt).toLocaleTimeString()} 開始
            {s.endedAt && `・${new Date(s.endedAt).toLocaleTimeString()} 終了`}）
            {s.analysisRun && <AnalysisStatus run={s.analysisRun} onRetry={retry} />}
          </li>
        ))}
      </ul>
    </main>
  );
}

function AnalysisStatus({
  run,
  onRetry,
  live,
}: {
  run: AnalysisRun;
  onRetry: (runId: string) => void;
  live?: boolean;
}) {
  const text = {
    pending: "整理中…",
    running: "整理中…",
    succeeded: run.summary
      ? `整理済み: 新規 ${run.summary.newItems}件・再登場 ${run.summary.reappearedItems}件・訂正 ${run.summary.corrections}か所`
      : "整理済み",
    failed: `整理できませんでした: ${run.error}`,
    interrupted: "整理が中断されました",
  }[run.status];
  const retryable = run.status === "failed" || run.status === "interrupted";
  return (
    <p className="mt-2 text-sm text-gray-700" aria-live={live ? "polite" : undefined}>
      {text}
      {retryable && (
        <button
          type="button"
          onClick={() => onRetry(run.id)}
          className="ml-2 rounded border border-gray-400 px-2 text-gray-800 hover:bg-gray-100"
        >
          再試行
        </button>
      )}
    </p>
  );
}

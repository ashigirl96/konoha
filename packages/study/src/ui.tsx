import type { DailyNote } from "@kotoha/note/contract";
import { DailyNoteEditor } from "@kotoha/note/ui";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import type { AnalysisRun, StudySession } from "./contract";

export type StudyApi = {
  start(): Promise<StudySession>;
  history(): Promise<StudySession[]>;
  openNote(sessionId: string): Promise<DailyNote>;
  saveNote(sessionId: string, text: string): Promise<DailyNote>;
  finish(sessionId: string): Promise<AnalysisRun | null>;
  analysisRun(runId: string): Promise<AnalysisRun>;
};

const pollMs = 1000;

export function TodayStudy({
  api,
  children,
}: {
  api: StudyApi;
  children?: (current: StudySession) => ReactNode;
}) {
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [error, setError] = useState<string>();
  const [run, setRun] = useState<AnalysisRun | null>();

  useEffect(() => {
    api.history().then(setSessions, (e: unknown) => setError(String(e)));
  }, [api]);

  const current = sessions[0];
  const noteApi = useMemo(
    () =>
      current && {
        open: () => api.openNote(current.id),
        save: (text: string) => api.saveNote(current.id, text),
      },
    [api, current],
  );

  const start = () =>
    api.start().then(
      (session) => {
        setSessions((prev) => [session, ...prev]);
        setRun(undefined);
      },
      (e: unknown) => setError(String(e)),
    );

  const finish = () =>
    current && api.finish(current.id).then(setRun, (e: unknown) => setError(String(e)));

  const runId = run?.id;
  const inProgress = run?.status === "pending" || run?.status === "running";
  useEffect(() => {
    if (!runId || !inProgress) return;
    const timer = setInterval(
      () => api.analysisRun(runId).then(setRun, (e: unknown) => setError(String(e))),
      pollMs,
    );
    return () => clearInterval(timer);
  }, [api, runId, inProgress]);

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
            disabled={inProgress}
            className="mt-4 rounded-lg bg-gray-800 px-5 py-2 font-medium text-white hover:bg-gray-900 disabled:opacity-50"
          >
            学習を終える
          </button>
          {run !== undefined && <AnalysisStatus run={run} />}
        </section>
      )}
      <h2 className="mt-8 mb-2 text-lg font-semibold">これまでの学習</h2>
      <ul className="space-y-1">
        {sessions.map((s) => (
          <li key={s.id} className="text-sm text-gray-700">
            {s.date}（{new Date(s.startedAt).toLocaleTimeString()} 開始）
          </li>
        ))}
      </ul>
    </main>
  );
}

function AnalysisStatus({ run }: { run: AnalysisRun | null }) {
  const text =
    run === null
      ? "整理する新しい入力はありません"
      : run.status === "failed"
        ? `整理できませんでした: ${run.error}`
        : run.status === "succeeded" && run.summary
          ? `整理済み: 新規 ${run.summary.newItems}件・再登場 ${run.summary.reappearedItems}件・訂正 ${run.summary.corrections}か所`
          : "整理中…";
  return (
    <p className="mt-2 text-sm text-gray-700" aria-live="polite">
      {text}
    </p>
  );
}

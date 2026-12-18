import { type ReactNode, useEffect, useState } from "react";

import type { StudySession } from "./contract";

export type StudyApi = {
  start(): Promise<StudySession>;
  history(): Promise<StudySession[]>;
};

export function TodayStudy({
  api,
  children,
}: {
  api: StudyApi;
  children?: (active: StudySession) => ReactNode;
}) {
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [active, setActive] = useState<StudySession>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.history().then(setSessions, (e: unknown) => setError(String(e)));
  }, [api]);

  const start = () =>
    api.start().then(
      (session) => {
        setActive(session);
        setSessions((prev) => [session, ...prev]);
      },
      (e: unknown) => setError(String(e)),
    );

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
      {active && children?.(active)}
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

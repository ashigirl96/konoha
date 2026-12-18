import type { ConversationView } from "@kotoha/conversation/contract";
import { ConversationLog, ConversationSettingsSummary } from "@kotoha/conversation/ui";
import type { DailyNote } from "@kotoha/note/contract";
import { DailyNoteEditor, NoteBlocksView } from "@kotoha/note/ui";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import {
  type AnalysisRun,
  type AnalysisSummary,
  copyTextOf,
  type PracticePlan,
  type PracticePlanState,
  type PracticePlanText,
  practiceTextLimit,
  type StudyHistoryEntry,
  type StudySession,
} from "./contract";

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

// How the learner managed comes before what was filed.
function summaryText(s: AnalysisSummary) {
  const filed = `新規 ${s.newItems}件・再登場 ${s.reappearedItems}件・訂正 ${s.corrections}か所`;
  if (s.hintRetries === undefined) return `整理済み: ${filed}`;
  return `ヒントで言い直せた ${s.hintRetries}件・英語が出てこなかった ${s.noEnglish}件（整理済み: ${filed}）`;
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
    succeeded: run.summary ? summaryText(run.summary) : "整理済み",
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

export type HistoryApi = {
  history(): Promise<StudySession[]>;
  note(date: string): Promise<DailyNote>;
  conversation(sessionId: string): Promise<ConversationView | null>;
};

type Day = { note: DailyNote; conversations: { session: StudySession; view: ConversationView }[] };

// A day's note and each of its studies' conversations; highlightId marks a note block or utterance.
export function StudyHistory({
  api,
  date,
  highlightId,
}: {
  api: HistoryApi;
  date?: string;
  highlightId?: string;
}) {
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [selected, setSelected] = useState(date);
  const [day, setDay] = useState<Day>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.history().then(setSessions, (e: unknown) => setError(String(e)));
  }, [api]);

  const dates = [...new Set(sessions.map((s) => s.date))];
  const shown = selected ?? dates[0];
  useEffect(() => {
    if (!shown) return;
    let current = true;
    const studies = sessions.filter((s) => s.date === shown).toReversed();
    Promise.all([
      api.note(shown),
      Promise.all(
        studies.map(async (session) => ({ session, view: await api.conversation(session.id) })),
      ),
    ]).then(
      ([note, withViews]) =>
        current &&
        setDay({
          note,
          conversations: withViews.flatMap(({ session, view }) =>
            view ? [{ session, view }] : [],
          ),
        }),
      (e: unknown) => current && setError(String(e)),
    );
    return () => {
      current = false;
    };
  }, [api, sessions, shown]);

  return (
    <section>
      <nav className="mb-6 flex flex-wrap gap-2" aria-label="日付">
        {dates.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={d === shown}
            onClick={() => setSelected(d)}
            className="rounded-full border px-3 py-1 text-sm aria-pressed:bg-indigo-600 aria-pressed:text-white"
          >
            {d}
          </button>
        ))}
      </nav>
      {error && <p className="text-red-600">{error}</p>}
      {dates.length === 0 && <p className="text-sm text-gray-500">まだ学習の記録はありません</p>}
      {day && (
        <>
          {day.conversations.map(({ session, view }, i) => (
            <article key={session.id} className="mb-6 rounded-lg border border-gray-200 p-3">
              <h2 className="mb-2 font-semibold">
                会話 {i + 1}（{new Date(session.startedAt).toLocaleTimeString()} 開始）
              </h2>
              <ConversationSettingsSummary settings={view.settings} />
              <ConversationLog view={view} highlightId={highlightId} />
            </article>
          ))}
          <h2 className="mb-2 font-semibold">メモ（{day.note.date}）</h2>
          {day.note.blocks.length > 0 ? (
            <NoteBlocksView note={day.note} highlightBlockId={highlightId} />
          ) : (
            <p className="text-sm text-gray-500">メモはありません</p>
          )}
        </>
      )}
    </section>
  );
}

export type PracticePlanApi = {
  get(): Promise<PracticePlanState>;
  regenerate(): Promise<PracticePlan>;
  exclude(usageId: string): Promise<PracticePlan>;
  edit(text: PracticePlanText): Promise<PracticePlan>;
  discardEdit(): Promise<void>;
};

// The next conversation's themes and body: take themes out, edit, regenerate, copy, then start.
export function PracticePlanView({ api, onStart }: { api: PracticePlanApi; onStart: () => void }) {
  const [state, setState] = useState<PracticePlanState>();
  const [status, setStatus] = useState<string>();

  const refresh = useCallback(
    () => api.get().then(setState, (e: unknown) => setStatus(String(e))),
    [api],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const run = (action: () => Promise<unknown>, done?: string) =>
    action().then(
      () => {
        setStatus(done);
        return refresh();
      },
      (e: unknown) => setStatus(String(e)),
    );

  if (!state) return <p className="text-sm">{status ?? "読み込み中"}</p>;
  const { current, proposal, error } = state;

  return (
    <section className="flex flex-col gap-6">
      {error && (
        <p className="rounded bg-amber-50 p-2 text-sm text-amber-800" role="alert">
          前回の整理のあと、学習前提を作れませんでした（{error}）。
          {current.id ? "前回の本文" : "定型文"}で会話を始められます。
          <button
            type="button"
            onClick={() => void run(api.regenerate)}
            className="ml-2 rounded border border-amber-700 px-2"
          >
            学習前提だけを再生成
          </button>
        </p>
      )}
      <Themes plan={current} onExclude={(id) => void run(() => api.exclude(id))} />
      <PlanEditor
        key={current.id ?? "fixed"}
        plan={current}
        onSave={(text) => void run(() => api.edit(text), "保存しました。次の会話で使います。")}
        onCopy={(text) =>
          void navigator.clipboard.writeText(copyTextOf(text)).then(
            () => setStatus("本文をコピーしました"),
            (e: unknown) => setStatus(`コピーできませんでした: ${String(e)}`),
          )
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void run(api.regenerate, "再生成しました")}
          className="rounded-lg border px-4 py-2"
        >
          再生成
        </button>
        <button
          type="button"
          onClick={onStart}
          className="rounded-lg bg-emerald-600 px-5 py-2 font-medium text-white hover:bg-emerald-700"
        >
          会話を始める
        </button>
        {status && (
          <p className="text-sm text-gray-700" role="status">
            {status}
          </p>
        )}
      </div>
      {proposal && (
        <section className="rounded-lg border border-indigo-200 p-4">
          <h2 className="font-semibold">新しい候補</h2>
          <p className="text-xs text-gray-600">
            編集した本文はそのまま使います。新しい候補を使うときだけ切り替えてください。
          </p>
          <Themes plan={proposal} />
          <pre className="mt-2 text-sm whitespace-pre-wrap">{copyTextOf(proposal)}</pre>
          <button
            type="button"
            onClick={() => void run(api.discardEdit, "新しい候補に切り替えました")}
            className="mt-2 rounded-lg border px-4 py-2"
          >
            この候補に切り替える
          </button>
        </section>
      )}
    </section>
  );
}

function Themes({
  plan,
  onExclude,
}: {
  plan: PracticePlan;
  onExclude?: (usageId: string) => void;
}) {
  if (plan.themes.length === 0)
    return (
      <p className="text-sm text-gray-700">
        まだ練習テーマはありません。最初は自由な会話から始めます。
      </p>
    );
  return (
    <ol className="mt-2 space-y-3">
      {plan.themes.map((t) => (
        <li key={t.usageId} className="rounded border border-gray-200 p-3 text-sm">
          <p className="font-semibold">
            {t.pattern} <span className="font-normal text-gray-600">— {t.meaning}</span>
          </p>
          {t.scene && <p>場面: {t.scene}</p>}
          <p className="text-gray-700">
            選んだ理由: {t.reason}
            {t.dates.length > 0 && `（${t.dates.join("・")}）`}
          </p>
          {onExclude && (
            <button
              type="button"
              onClick={() => onExclude(t.usageId)}
              className="mt-1 rounded border px-2 text-xs"
            >
              候補から外す
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}

function PlanEditor({
  plan,
  onSave,
  onCopy,
}: {
  plan: PracticePlan;
  onSave: (text: PracticePlanText) => void;
  onCopy: (text: PracticePlanText) => void;
}) {
  const [chat, setChat] = useState(plan.chat);
  const [practice, setPractice] = useState(plan.practice ?? "");
  const text = { chat, practice: practice.trim() ? practice : null };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(text);
      }}
      className="flex flex-col gap-3"
    >
      <p className="text-xs text-gray-600">
        {plan.edited ? "編集した本文" : "自動で作った本文"}
        {plan.createdAt && `（${new Date(plan.createdAt).toLocaleString()}）`}
      </p>
      <label className="flex flex-col text-sm">
        雑談の進め方
        <textarea
          value={chat}
          onChange={(e) => setChat(e.target.value)}
          maxLength={2000}
          rows={3}
          className="mt-1 rounded border px-2 py-1"
        />
      </label>
      <label className="flex flex-col text-sm">
        練習の進め方（「練習に移る」で GPT-Live に送ります）
        <textarea
          value={practice}
          onChange={(e) => setPractice(e.target.value)}
          maxLength={practiceTextLimit}
          rows={6}
          className="mt-1 rounded border px-2 py-1"
        />
      </label>
      <div className="flex gap-3">
        <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-white">
          本文を保存
        </button>
        <button type="button" onClick={() => onCopy(text)} className="rounded-lg border px-4 py-2">
          本文をコピー（外部の ChatGPT 用）
        </button>
      </div>
    </form>
  );
}

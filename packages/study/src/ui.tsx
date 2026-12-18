import type { ConversationView } from "@kotoha/conversation/contract";
import { ConversationLog, ConversationSettingsSummary } from "@kotoha/conversation/ui";
import type { Usage } from "@kotoha/knowledge/contract";
import type { DailyNote } from "@kotoha/note/contract";
import { DailyNoteEditor, NoteBlocksView } from "@kotoha/note/ui";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import {
  type AnalysisRun,
  type AnalysisSummary,
  copyTextOf,
  type DeletionImpact,
  type DeletionScope,
  type DeletionTarget,
  type ExternalSend,
  type PracticePlan,
  type PracticePlanState,
  type PracticePlanText,
  practiceTextLimit,
  type SplitOutcome,
  type StudyHistoryEntry,
  type StudySession,
  type UsageParts,
  type UsageSplit,
} from "./contract";

export type StudyApi = {
  start(): Promise<StudySession>;
  history(): Promise<StudyHistoryEntry[]>;
  openNote(sessionId: string): Promise<DailyNote>;
  saveNote(sessionId: string, text: string): Promise<DailyNote>;
  finish(sessionId: string): Promise<AnalysisRun | null>;
  retry(runId: string): Promise<AnalysisRun>;
  reanalyzeHeld(sessionId: string): Promise<AnalysisRun | null>;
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
  const reanalyzeHeld = (sessionId: string) => api.reanalyzeHeld(sessionId).then(refresh, onError);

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
          <HeldList
            session={current}
            busy={isActive(current.analysisRun)}
            onReanalyze={reanalyzeHeld}
          />
        </section>
      )}
      <h2 className="mt-8 mb-2 text-lg font-semibold">これまでの学習</h2>
      <ul className="space-y-1">
        {sessions.map((s) => (
          <li key={s.id} className="text-sm text-gray-700">
            {s.date}（{new Date(s.startedAt).toLocaleTimeString()} 開始
            {s.endedAt && `・${new Date(s.endedAt).toLocaleTimeString()} 終了`}）
            {s.analysisRun && <AnalysisStatus run={s.analysisRun} onRetry={retry} />}
            {s !== current && (
              <HeldList session={s} busy={isActive(s.analysisRun)} onReanalyze={reanalyzeHeld} />
            )}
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

const heldReason: Record<string, string> = {
  incomplete: "通話が切れて途中で終わった発言",
  lookup_failed: "過去の項目を確かめられなかった",
  transcript_note_mismatch: "文字起こしとメモが食い違う",
  meaning_unsettled: "意味を決められない",
};

// What the analysis left undecided, as originally written, until the learner adds a note and asks again.
function HeldList({
  session,
  busy,
  onReanalyze,
}: {
  session: StudyHistoryEntry;
  busy: boolean;
  onReanalyze: (sessionId: string) => void;
}) {
  if (session.held.length === 0) return null;
  return (
    <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm">
      <p className="font-semibold">保留（{session.held.length}件）</p>
      <ul className="my-1 space-y-1">
        {session.held.map((h) => (
          <li key={h.id}>
            {h.sources.map((s) => s.excerpt).join(" / ")}
            <span className="ml-2 text-gray-600">（{heldReason[h.reason] ?? h.reason}）</span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => onReanalyze(session.id)}
        disabled={busy}
        className="rounded border border-gray-400 px-2 text-gray-800 hover:bg-gray-100 disabled:opacity-50"
      >
        メモを足して再整理
      </button>
    </div>
  );
}

export type HistoryApi = {
  history(): Promise<StudySession[]>;
  note(date: string): Promise<DailyNote>;
  conversation(sessionId: string): Promise<ConversationView | null>;
  deletionImpact(target: DeletionTarget): Promise<DeletionImpact>;
  delete(target: DeletionTarget, scope: DeletionScope): Promise<DeletionImpact>;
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
  const [deleting, setDeleting] = useState<{ target: DeletionTarget; impact: DeletionImpact }>();
  const [deleted, setDeleted] = useState(0);

  useEffect(() => {
    api.history().then(setSessions, (e: unknown) => setError(String(e)));
  }, [api, deleted]);
  const confirm = (target: DeletionTarget) =>
    deleting &&
    JSON.stringify(deleting.target) === JSON.stringify(target) && (
      <ConfirmDeletion
        api={api}
        {...deleting}
        onDone={(done) => {
          setDeleting(undefined);
          if (done) setDeleted((n) => n + 1);
        }}
        onError={(e) => setError(String(e))}
      />
    );
  const deleteButton = (target: DeletionTarget, label: string) => (
    <button
      type="button"
      onClick={() =>
        api.deletionImpact(target).then(
          (impact) => setDeleting({ target, impact }),
          (e: unknown) => setError(String(e)),
        )
      }
      className="ml-2 text-xs font-normal text-gray-500 hover:text-red-700"
    >
      {label}
    </button>
  );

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
                {deleteButton({ type: "conversation", sessionId: session.id }, "この会話を削除")}
              </h2>
              {confirm({ type: "conversation", sessionId: session.id })}
              <ConversationSettingsSummary settings={view.settings} />
              <ConversationLog view={view} highlightId={highlightId} />
            </article>
          ))}
          <h2 className="mb-2 font-semibold">
            メモ（{day.note.date}）
            {day.note.blocks.length > 0 &&
              deleteButton({ type: "note", date: day.note.date }, "このメモを削除")}
          </h2>
          {confirm({ type: "note", date: day.note.date })}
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

// Shows what the deletion reaches before doing it, and lets the learner also delete the same
// sentence where it is left in review items or other notes.
function ConfirmDeletion({
  api,
  target,
  impact,
  onDone,
  onError,
}: {
  api: HistoryApi;
  target: DeletionTarget;
  impact: DeletionImpact;
  onDone(deleted: boolean): void;
  onError(e: unknown): void;
}) {
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [blockIds, setBlockIds] = useState<string[]>([]);
  const toggle = (ids: string[], id: string) =>
    ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  const run = () =>
    api
      .delete(target, {
        itemIds,
        noteBlocks: impact.sameText.noteBlocks.filter((b) => blockIds.includes(b.blockId)),
      })
      .then(() => onDone(true), onError);
  const { items, noteBlocks } = impact.sameText;
  return (
    <div role="alertdialog" className="mb-3 rounded border border-red-300 bg-red-50 p-3 text-sm">
      <p>
        {target.type === "conversation" ? "この会話" : "このメモ"}
        の原文と、整理に使った入力の写しを削除します。出典 {impact.sources} 件が外れ、復習項目{" "}
        {impact.items} 件と学習の記録 {impact.observations} 件に影響します。根拠がなくなる記録{" "}
        {impact.excludedObservations} 件は集計から外れます。
      </p>
      {items.length + noteBlocks.length > 0 && (
        <fieldset className="mt-2">
          <legend>同じ文が残っています。あわせて削除するものを選べます。</legend>
          {items.map((i) => (
            <label key={i.id} className="block">
              <input
                type="checkbox"
                checked={itemIds.includes(i.id)}
                onChange={() => setItemIds(toggle(itemIds, i.id))}
              />{" "}
              復習項目: {i.headword}
            </label>
          ))}
          {noteBlocks.map((b) => (
            <label key={b.blockId} className="block">
              <input
                type="checkbox"
                checked={blockIds.includes(b.blockId)}
                onChange={() => setBlockIds(toggle(blockIds, b.blockId))}
              />{" "}
              {b.date} のメモ: {b.text}
            </label>
          ))}
        </fieldset>
      )}
      <button
        type="button"
        onClick={run}
        className="mt-2 mr-2 rounded bg-red-700 px-3 py-1 text-white"
      >
        削除する
      </button>
      <button type="button" onClick={() => onDone(false)} className="text-gray-700">
        やめる
      </button>
    </div>
  );
}

export type SendHistoryApi = {
  sends(): Promise<ExternalSend[]>;
  delete(ids: string[]): Promise<void>;
};

const destinations = { openai: "OpenAI（GPT-Live）", anthropic: "Anthropic（Claude）" };

function scopeText({ scope }: ExternalSend) {
  if (scope.kind === "liveSession") return `${scope.date} の会話: 会話の設定と通話の音声`;
  return `${scope.date} の整理: メモ ${scope.noteBlocks} 件・発言 ${scope.utterances} 件・星 ${scope.bookmarks} 件と、照合のための過去の学習`;
}

export function SendHistory({ api }: { api: SendHistoryApi }) {
  const [sends, setSends] = useState<ExternalSend[]>([]);
  const [error, setError] = useState<string>();
  const load = useCallback(
    () => api.sends().then(setSends, (e: unknown) => setError(String(e))),
    [api],
  );
  useEffect(() => {
    load();
  }, [load]);
  const remove = (ids: string[]) => api.delete(ids).then(load, (e: unknown) => setError(String(e)));

  return (
    <section>
      <p className="mb-2 text-sm text-gray-700">
        外部のサービスへ送った日時・送信先・対象を記録しています。送った本文や API
        キーは記録しません。ここで削除しても、送信先のサービス側の記録と、作成済みのバックアップや書き出したファイルには反映されません。
      </p>
      {error && <p className="text-red-600">{error}</p>}
      {sends.length === 0 ? (
        <p className="text-sm text-gray-500">送信履歴はありません</p>
      ) : (
        <button
          type="button"
          onClick={() => remove(sends.map((s) => s.id))}
          className="mb-2 rounded border border-gray-400 px-2 text-sm hover:bg-gray-100"
        >
          すべて削除
        </button>
      )}
      <ul className="space-y-1">
        {sends.map((s) => (
          <li key={s.id} className="text-sm text-gray-700">
            {new Date(s.sentAt).toLocaleString()}・{destinations[s.destination]}・{scopeText(s)}
            <button
              type="button"
              onClick={() => remove([s.id])}
              className="ml-2 text-xs text-gray-500 hover:text-red-700"
            >
              削除
            </button>
          </li>
        ))}
      </ul>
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

export type UsageRepairApi = {
  parts(usageId: string): Promise<UsageParts>;
  unmerge(mergeId: string): Promise<void>;
  split(usageId: string, split: UsageSplit): Promise<SplitOutcome>;
};

// Puts right a usage analysis got wrong: undo a merge, or split chosen examples and events off it.
export function UsageRepair({
  api,
  usage,
  onChanged,
  onOpenUsage,
}: {
  api: UsageRepairApi;
  usage: Usage;
  onChanged(): void;
  onOpenUsage(usage: Usage): void;
}) {
  const [parts, setParts] = useState<UsageParts>();
  const [splitting, setSplitting] = useState(false);
  const [done, setDone] = useState<SplitOutcome>();
  const [error, setError] = useState<string>();

  const load = useCallback(
    () => api.parts(usage.id).then(setParts, (e: unknown) => setError(String(e))),
    [api, usage.id],
  );
  useEffect(() => {
    load();
  }, [load]);
  const changed = () => {
    load();
    onChanged();
  };

  return (
    <section className="mb-6 space-y-2 text-sm">
      {error && <p className="text-red-600">{error}</p>}
      {parts?.merges.map((m) => (
        <p key={m.id}>
          整理で「{m.usage.pattern}」（{m.usage.meaning}）をこの用法にまとめました
          <button
            type="button"
            onClick={() => api.unmerge(m.id).then(changed, (e: unknown) => setError(String(e)))}
            className="ml-2 text-xs text-red-700 hover:underline"
          >
            統合を取り消す
          </button>
        </p>
      ))}
      {done && (
        <p role="status">
          「
          <button
            type="button"
            onClick={() => onOpenUsage(done.usage)}
            className="text-indigo-700 hover:underline"
          >
            {done.usage.pattern}
          </button>
          」に分けました。
          {done.heldObservations + done.heldReviews > 0 &&
            `どちらの用法か決められない記録 ${done.heldObservations} 件と復習 ${done.heldReviews} 件は、どちらにも数えず保留にしました。`}
        </p>
      )}
      {parts && !splitting && (
        <button
          type="button"
          onClick={() => setSplitting(true)}
          className="text-xs text-indigo-700 hover:underline"
        >
          例文や記録を別の用法に分ける
        </button>
      )}
      {parts && splitting && (
        <SplitForm
          parts={parts}
          onCancel={() => setSplitting(false)}
          onSplit={(split) =>
            api.split(usage.id, split).then(
              (outcome) => {
                setDone(outcome);
                setSplitting(false);
                changed();
              },
              (e: unknown) => setError(String(e)),
            )
          }
        />
      )}
    </section>
  );
}

function SplitForm({
  parts,
  onSplit,
  onCancel,
}: {
  parts: UsageParts;
  onSplit(split: UsageSplit): void;
  onCancel(): void;
}) {
  const [pattern, setPattern] = useState("");
  const [meaning, setMeaning] = useState("");
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [observationIds, setObservationIds] = useState<string[]>([]);
  const toggle = (set: typeof setItemIds, id: string) => (on: boolean) =>
    set((ids) => (on ? [...ids, id] : ids.filter((i) => i !== id)));

  return (
    <form
      className="space-y-2 rounded-lg border border-gray-200 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSplit({ pattern, meaning, itemIds, observationIds });
      }}
    >
      <label className="block">
        新しい用法の型
        <input
          required
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          placeholder="ask someone to do something"
          className="mt-1 w-full rounded border border-gray-300 p-1"
        />
      </label>
      <label className="block">
        意味
        <input
          required
          value={meaning}
          onChange={(e) => setMeaning(e.target.value)}
          className="mt-1 w-full rounded border border-gray-300 p-1"
        />
      </label>
      <fieldset>
        <legend className="text-gray-600">移す項目</legend>
        {parts.items.map((i) => (
          <Check key={i.id} onChange={toggle(setItemIds, i.id)}>
            {i.headword}
          </Check>
        ))}
      </fieldset>
      <fieldset>
        <legend className="text-gray-600">移す記録</legend>
        {parts.observations.map((o) => (
          <Check key={o.id} onChange={toggle(setObservationIds, o.id)}>
            {o.date} {o.label}: {o.sources.map((s) => s.excerpt).join(" / ")}
          </Check>
        ))}
      </fieldset>
      <p className="text-xs text-gray-600">
        選ばなかった記録のうち、移す項目と同じ発言やメモに基づくものは、どちらにも数えず保留にします。
      </p>
      <button type="submit" className="rounded bg-indigo-600 px-3 py-1 text-white">
        分ける
      </button>
      <button type="button" onClick={onCancel} className="ml-2 text-gray-600">
        やめる
      </button>
    </form>
  );
}

function Check({ children, onChange }: { children: ReactNode; onChange(on: boolean): void }) {
  return (
    <label className="block">
      <input type="checkbox" onChange={(e) => onChange(e.target.checked)} className="mr-2" />
      {children}
    </label>
  );
}

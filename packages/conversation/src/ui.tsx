import { type FormEvent, Fragment, useCallback, useEffect, useRef, useState } from "react";

import { LiveCall, type LiveCallState } from "./browser";
import {
  type ConversationSettings,
  type ConversationView,
  isBookmarkCommand,
  liveVoices,
  type RecordedEvent,
  switchInstructions,
} from "./contract";

export type ConversationApi = {
  hasApiKey(): Promise<boolean>;
  setApiKey(key: string): Promise<void>;
  connect(
    studySessionId: string,
    offerSdp: string,
  ): Promise<{ connectionId: string; answerSdp: string }>;
  record(connectionId: string, events: RecordedEvent[]): Promise<void>;
  end(connectionId: string): Promise<void>;
  get(studySessionId: string): Promise<ConversationView | null>;
  setBookmark(utteranceId: string, on: boolean): Promise<void>;
  // The Practice Plan's instructions for 練習に移る; null when there is nothing to practice.
  startPractice(studySessionId: string): Promise<string | null>;
};

const statusLabel: Record<LiveCallState["status"], string> = {
  connecting: "接続中",
  live: "通話中",
  closing: "終了処理中",
  ended: "終了",
  lost: "切断",
  failed: "接続できません",
};

export function LiveConversation({
  studySessionId,
  api,
  onCall,
}: {
  studySessionId: string;
  api: ConversationApi;
  // Lets the app hang up before finishing, so the rest of the transcript is saved first.
  onCall?: (call: LiveCall) => void;
}) {
  const [keyConfigured, setKeyConfigured] = useState<boolean>();
  const [call, setCall] = useState<LiveCall>();
  const [state, setState] = useState<LiveCallState>();
  const [view, setView] = useState<ConversationView | null>(null);
  const [error, setError] = useState<string>();
  const [marked, setMarked] = useState(false);
  const [noPractice, setNoPractice] = useState(false);

  const refresh = useCallback(
    () => api.get(studySessionId).then(setView, (e: unknown) => setError(String(e))),
    [api, studySessionId],
  );
  useEffect(() => {
    api.hasApiKey().then(setKeyConfigured, (e: unknown) => setError(String(e)));
  }, [api]);
  useEffect(() => {
    void refresh();
  }, [refresh, state?.unsaved, state?.status]);

  const start = () => {
    const next = new LiveCall(
      {
        connect: (sdp) => api.connect(studySessionId, sdp),
        record: api.record,
        end: api.end,
      },
      setState,
    );
    setCall(next);
    onCall?.(next);
    void next.start();
  };

  const inCall = state && ["connecting", "live", "closing"].includes(state.status);
  const live = state?.status === "live";

  const bookmark = useCallback(() => {
    call?.bookmark();
    setMarked(true);
  }, [call]);
  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.key.toLowerCase() !== "d") return;
      e.preventDefault();
      bookmark();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live, bookmark]);

  const switchSection = () => {
    if (!call) return;
    if (state?.section === "practice") return call.switchTo("chat", switchInstructions.chat);
    api.startPractice(studySessionId).then(
      (plan) => {
        setNoPractice(plan === null);
        if (plan !== null) call.switchTo("practice", switchInstructions.practice(plan));
      },
      (e: unknown) => setError(String(e)),
    );
  };

  const toggleBookmark = (utteranceId: string, on: boolean) =>
    api.setBookmark(utteranceId, on).then(refresh, (e: unknown) => setError(String(e)));
  const gapPossible = view?.connections.some((c) => c.state === "gapPossible");

  if (keyConfigured === false)
    return (
      <>
        <ApiKeyForm
          onSave={(key) =>
            api.setApiKey(key).then(
              () => setKeyConfigured(true),
              (e: unknown) => setError(String(e)),
            )
          }
        />
        {error && <p className="mt-2 text-red-600">{error}</p>}
      </>
    );

  return (
    <section className="mt-8">
      <div className="flex items-center gap-3">
        {!inCall && (
          <button
            type="button"
            onClick={start}
            disabled={keyConfigured !== true}
            className="rounded-lg bg-emerald-600 px-5 py-2 font-medium text-white hover:bg-emerald-700"
          >
            {view?.connections.length ? "再接続する" : "英会話を始める"}
          </button>
        )}
        {inCall && call && (
          <>
            <button
              type="button"
              onClick={() => call.setMuted(!state.muted)}
              aria-pressed={state.muted}
              className="rounded-lg border px-4 py-2"
            >
              {state.muted ? "ミュートを解除" : "ミュート"}
            </button>
            <button
              type="button"
              onClick={() => void call.hangUp()}
              disabled={state.status === "closing"}
              className="rounded-lg border px-4 py-2"
            >
              通話を終える
            </button>
            <button
              type="button"
              onClick={bookmark}
              disabled={!live}
              className="rounded-lg border px-4 py-2"
            >
              直前の発言に印を付ける（⌘D）
            </button>
            <button
              type="button"
              onClick={switchSection}
              disabled={!live || state.switching}
              className="rounded-lg border border-emerald-600 px-4 py-2 text-emerald-700"
            >
              {state.section === "practice" ? "雑談に戻る" : "練習に移る"}
            </button>
          </>
        )}
      </div>
      {live && state.section === "practice" && (
        <p className="mt-2 text-sm text-emerald-700" role="status">
          練習中（学習前提の場面を一問ずつ出してもらいます）
        </p>
      )}
      {noPractice && live && state.section === "chat" && (
        <p className="mt-2 text-sm text-gray-700" aria-live="polite">
          練習するテーマはまだありません。このまま自由に話しましょう。
        </p>
      )}
      {marked && live && (
        <p className="mt-2 text-sm text-gray-700" aria-live="polite">
          直前の発言に印を付けました
        </p>
      )}
      {state && (
        <p className="mt-3 text-sm text-gray-700" role="status">
          接続: {statusLabel[state.status]} ／ マイク:{" "}
          {state.mic === "denied"
            ? "使えません"
            : state.mic === "pending"
              ? "確認中"
              : state.muted
                ? "ミュート中"
                : "オン"}
          {state.unsaved > 0 && ` ／ 未保存: ${state.unsaved} 件`}
        </p>
      )}
      {(error ?? state?.error) && <p className="mt-2 text-red-600">{error ?? state?.error}</p>}
      {gapPossible && (
        <p className="mt-3 rounded bg-amber-50 p-2 text-sm text-amber-800" role="alert">
          通話が途中で切れたため、文字起こしの一部が欠けている可能性があります。再接続して続けるか、そのまま学習を終えられます。
        </p>
      )}
      {view && <ConversationLog view={view} onToggleBookmark={toggleBookmark} />}
    </section>
  );
}

export function ConversationLog({
  view,
  highlightId,
  onToggleBookmark,
}: {
  view: ConversationView;
  highlightId?: string;
  // Without it the stars are shown but cannot be changed.
  onToggleBookmark?: (utteranceId: string, on: boolean) => void;
}) {
  const [jumpedTo, setJumpedTo] = useState<string>();
  const focused = jumpedTo ?? highlightId;
  const highlighted = useRef<HTMLLIElement>(null);
  useEffect(() => highlighted.current?.scrollIntoView({ block: "center" }), [focused]);
  const connectedAt = new Map(view.connections.map((c) => [c.id, Date.parse(c.connectedAt)]));
  const marked = new Set(view.bookmarks.map((b) => b.utteranceId));
  const textOf = new Map(view.utterances.map((u) => [u.id, u.text]));
  return (
    <>
      {view.bookmarks.length > 0 && (
        <nav className="mt-4 text-sm" aria-label="印を付けた発言">
          <p className="text-gray-600">印を付けた発言</p>
          <ul className="mt-1 space-y-1">
            {view.bookmarks.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => setJumpedTo(b.utteranceId)}
                  className="text-left text-indigo-700 hover:underline"
                >
                  ★ {textOf.get(b.utteranceId)}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <ol className="mt-4 space-y-2">
        {view.utterances.map((u) => {
          const on = marked.has(u.id);
          const command = isBookmarkCommand(u);
          return (
            <li
              key={u.id}
              ref={u.id === focused ? highlighted : undefined}
              className={`text-sm ${u.id === focused ? "rounded bg-yellow-100" : ""} ${command ? "text-gray-400" : ""}`}
            >
              {onToggleBookmark && !command ? (
                <button
                  type="button"
                  onClick={() => onToggleBookmark(u.id, !on)}
                  aria-pressed={on}
                  aria-label="印を付ける"
                  className={`mr-2 ${on ? "text-amber-500" : "text-gray-300 hover:text-gray-500"}`}
                >
                  {on ? "★" : "☆"}
                </button>
              ) : (
                on && (
                  <span className="mr-2 text-amber-500" role="img" aria-label="印あり">
                    ★
                  </span>
                )
              )}
              <span className="mr-2 text-gray-500">
                {new Date((connectedAt.get(u.connectionId) ?? 0) + u.startMs).toLocaleTimeString()}
              </span>
              <span className="mr-2 font-semibold">
                {u.speaker === "learner" ? "自分" : "GPT-Live"}
              </span>
              {u.section === "practice" && (
                <span className="mr-2 text-xs text-emerald-700">練習</span>
              )}
              {u.text}
              {command && <span className="ml-2 text-xs">（印を付ける指示・整理の対象外）</span>}
              {u.possiblyIncomplete && (
                <span className="ml-2 text-xs text-amber-700">（途中で切れた可能性）</span>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}

// The settings a study's conversation used, as the settings screen words them.
export function ConversationSettingsSummary({ settings }: { settings: ConversationSettings }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs text-gray-600">
      {(Object.keys(choices) as (keyof typeof choices)[]).map((key) => (
        <Fragment key={key}>
          <dt>{choices[key].label}</dt>
          <dd>{(choices[key].options as Record<string, string>)[settings[key]]}</dd>
        </Fragment>
      ))}
      <dt>声</dt>
      <dd>{settings.voice}</dd>
      {settings.customInstructions.trim() && (
        <>
          <dt>カスタム指示</dt>
          <dd className="whitespace-pre-wrap">{settings.customInstructions}</dd>
        </>
      )}
    </dl>
  );
}

function ApiKeyForm({ onSave }: { onSave: (key: string) => Promise<void> }) {
  const [key, setKey] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (key.trim()) void onSave(key);
  };
  return (
    <form onSubmit={submit} className="mt-8 flex items-end gap-2">
      <label className="flex flex-col text-sm">
        OpenAI の API キー（Keychain に保存します）
        <input
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          autoComplete="off"
          className="mt-1 w-80 rounded border px-2 py-1"
        />
      </label>
      <button type="submit" className="rounded-lg border px-4 py-1.5">
        保存
      </button>
    </form>
  );
}

export type SettingsApi = {
  get(): Promise<ConversationSettings>;
  save(settings: ConversationSettings): Promise<void>;
};

const choices = {
  explanation: {
    label: "会話と解説",
    options: {
      japaneseOnRequest: "英語で会話し、頼んだときは日本語で短く説明する",
      englishOnly: "説明も英語で受ける",
    },
  },
  speed: {
    label: "速度",
    options: { slow: "ゆっくり", slightlySlow: "ややゆっくり", natural: "ふつう" },
  },
  correction: {
    label: "訂正と再挑戦",
    options: {
      onRequest: "頼んだときだけ訂正する",
      brief: "大事な誤りに短いヒントを1回出し、言い直してもらう",
    },
  },
  responseWait: {
    label: "返答までの間",
    options: { long: "長めに待つ（言いよどみや短い沈黙で質問を重ねない）", normal: "ふつう" },
  },
} as const;

export function ConversationSettingsForm({ api }: { api: SettingsApi }) {
  const [settings, setSettings] = useState<ConversationSettings>();
  const [status, setStatus] = useState<string>();

  useEffect(() => {
    api.get().then(setSettings, (e: unknown) => setStatus(String(e)));
  }, [api]);

  if (!settings) return <p className="mt-4 text-sm">{status ?? "読み込み中"}</p>;

  const set = (patch: Partial<ConversationSettings>) => {
    setSettings({ ...settings, ...patch });
    setStatus(undefined);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    api.save(settings).then(
      () => setStatus("保存しました。次の学習の会話から使います。"),
      (error: unknown) => setStatus(String(error)),
    );
  };

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
      {(Object.keys(choices) as (keyof typeof choices)[]).map((key) => (
        <label key={key} className="flex flex-col text-sm">
          {choices[key].label}
          <select
            value={settings[key]}
            onChange={(e) => set({ [key]: e.target.value })}
            className="mt-1 rounded border px-2 py-1"
          >
            {Object.entries(choices[key].options).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ))}
      <label className="flex flex-col text-sm">
        声
        <select
          value={settings.voice}
          onChange={(e) => set({ voice: e.target.value as ConversationSettings["voice"] })}
          className="mt-1 rounded border px-2 py-1"
        >
          {liveVoices.map((voice) => (
            <option key={voice} value={voice}>
              {voice === "marin" ? "marin（標準）" : voice}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col text-sm">
        カスタム指示（毎回の会話で使う希望。練習テーマは学習前提で管理します）
        <textarea
          value={settings.customInstructions}
          onChange={(e) => set({ customInstructions: e.target.value })}
          maxLength={2000}
          rows={4}
          placeholder="例: 質問は一度に一つにしてください"
          className="mt-1 rounded border px-2 py-1"
        />
      </label>
      <div className="flex items-center gap-3">
        <button type="submit" className="rounded-lg bg-indigo-600 px-5 py-2 font-medium text-white">
          保存
        </button>
        {status && (
          <p className="text-sm text-gray-700" role="status">
            {status}
          </p>
        )}
      </div>
    </form>
  );
}

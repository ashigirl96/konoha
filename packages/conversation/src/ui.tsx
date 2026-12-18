import { type FormEvent, Fragment, useCallback, useEffect, useRef, useState } from "react";

import { LiveCall, type LiveCallState } from "./browser";
import {
  type ConversationSettings,
  type ConversationView,
  liveVoices,
  type RecordedEvent,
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
          </>
        )}
      </div>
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
      {view && <ConversationLog view={view} />}
    </section>
  );
}

export function ConversationLog({
  view,
  highlightId,
}: {
  view: ConversationView;
  highlightId?: string;
}) {
  const highlighted = useRef<HTMLLIElement>(null);
  useEffect(() => highlighted.current?.scrollIntoView({ block: "center" }), [highlightId]);
  const connectedAt = new Map(view.connections.map((c) => [c.id, Date.parse(c.connectedAt)]));
  return (
    <ol className="mt-4 space-y-2">
      {view.utterances.map((u) => (
        <li
          key={u.id}
          ref={u.id === highlightId ? highlighted : undefined}
          className={u.id === highlightId ? "rounded bg-yellow-100 text-sm" : "text-sm"}
        >
          <span className="mr-2 text-gray-500">
            {new Date((connectedAt.get(u.connectionId) ?? 0) + u.startMs).toLocaleTimeString()}
          </span>
          <span className="mr-2 font-semibold">
            {u.speaker === "learner" ? "自分" : "GPT-Live"}
          </span>
          {u.text}
          {u.possiblyIncomplete && (
            <span className="ml-2 text-xs text-amber-700">（途中で切れた可能性）</span>
          )}
        </li>
      ))}
    </ol>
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

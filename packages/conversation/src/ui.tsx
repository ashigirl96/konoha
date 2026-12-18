import { type FormEvent, useCallback, useEffect, useState } from "react";

import { LiveCall, type LiveCallState } from "./browser";
import type { ConversationView, RecordedEvent } from "./contract";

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
}: {
  studySessionId: string;
  api: ConversationApi;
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
    void next.start();
  };

  const inCall = state && ["connecting", "live", "closing"].includes(state.status);
  const gapPossible = view?.connections.some((c) => c.state === "gapPossible");
  const connectedAt = new Map(view?.connections.map((c) => [c.id, Date.parse(c.connectedAt)]));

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
      <ol className="mt-4 space-y-2">
        {view?.utterances.map((u) => (
          <li key={u.id} className="text-sm">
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
    </section>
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

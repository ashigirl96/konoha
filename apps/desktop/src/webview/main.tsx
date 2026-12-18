import type { LiveCall } from "@kotoha/conversation/browser";
import {
  type ConversationApi,
  ConversationSettingsForm,
  LiveConversation,
  type SettingsApi,
} from "@kotoha/conversation/ui";
import type { KnowledgeKind, KnowledgeSource, Usage } from "@kotoha/knowledge/contract";
import { Library } from "@kotoha/knowledge/ui";
import { UsageHistory } from "@kotoha/learner/ui";
import type { DeletionScope, DeletionTarget } from "@kotoha/study/contract";
import { SendHistory, StudyHistory, TodayStudy } from "@kotoha/study/ui";
import { Electroview } from "electrobun/view";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

import { type AppRPC, maxRequestTime } from "../rpc";

const rpc = Electroview.defineRPC<AppRPC>({
  maxRequestTime,
  handlers: { requests: {}, messages: {} },
});
new Electroview({ rpc });

let activeCall: LiveCall | undefined;

const studyApi = {
  start: () => rpc.request["study.start"](),
  history: () => rpc.request["study.history"](),
  openNote: (sessionId: string) => rpc.request["study.openNote"]({ sessionId }),
  saveNote: (sessionId: string, text: string) => rpc.request["study.saveNote"]({ sessionId, text }),
  // Hanging up first saves the rest of the transcript, so the analysis sees every received utterance.
  finish: async (sessionId: string) => {
    if (activeCall && ["connecting", "live", "closing"].includes(activeCall.state.status))
      await activeCall.hangUp();
    return rpc.request["study.finish"]({ sessionId });
  },
  retry: (runId: string) => rpc.request["study.retry"]({ runId }),
};

const historyApi = {
  history: () => rpc.request["study.history"](),
  note: (date: string) => rpc.request["note.get"]({ date }),
  conversation: (studySessionId: string) => rpc.request["conversation.get"]({ studySessionId }),
  deletionImpact: (target: DeletionTarget) => rpc.request["study.deletionImpact"]({ target }),
  delete: (target: DeletionTarget, scope: DeletionScope) =>
    rpc.request["study.delete"]({ target, scope }),
};

const sendHistoryApi = {
  sends: () => rpc.request["study.sends"](),
  delete: (ids: string[]) => rpc.request["study.deleteSends"]({ ids }),
};

const libraryApi = {
  search: (kind: KnowledgeKind, query: string) => rpc.request["library.search"]({ kind, query }),
  deletionImpact: (itemId: string) => rpc.request["library.deletionImpact"]({ itemId }),
  delete: (itemId: string) => rpc.request["library.delete"]({ itemId }),
};

const usageHistoryApi = {
  history: (usageId: string) => rpc.request["learner.usageHistory"]({ usageId }),
};

const conversationApi: ConversationApi = {
  hasApiKey: () => rpc.request["conversation.hasApiKey"](),
  setApiKey: (key) => rpc.request["conversation.setApiKey"]({ key }),
  connect: (studySessionId, offerSdp) =>
    rpc.request["conversation.connect"]({ studySessionId, offerSdp }),
  record: (connectionId, events) => rpc.request["conversation.record"]({ connectionId, events }),
  end: (connectionId) => rpc.request["conversation.end"]({ connectionId }),
  get: (studySessionId) => rpc.request["conversation.get"]({ studySessionId }),
  setBookmark: (utteranceId, on) => rpc.request["conversation.setBookmark"]({ utteranceId, on }),
};

const settingsApi: SettingsApi = {
  get: () => rpc.request["conversation.getSettings"](),
  save: (settings) => rpc.request["conversation.saveSettings"]({ settings }),
};

type Screen =
  | { name: "today" | "library" | "history" | "settings" }
  | { name: "source"; date: string; highlightId: string }
  | { name: "usage"; usage: Usage };

const tabs = [
  { name: "today", label: "今日の学習" },
  { name: "library", label: "ライブラリ" },
  { name: "history", label: "学習履歴" },
  { name: "settings", label: "設定" },
] as const;

function App() {
  const [screen, setScreen] = useState<Screen>({ name: "today" });
  const [libraryVisit, setLibraryVisit] = useState(0);

  const openSource = (s: KnowledgeSource) =>
    setScreen({
      name: "source",
      date: s.date,
      highlightId: "blockId" in s ? s.blockId : s.utteranceId,
    });

  return (
    <>
      <nav className="mx-auto flex max-w-2xl gap-4 px-8 pt-4 text-sm">
        {tabs.map((t) => (
          <button
            key={t.name}
            type="button"
            onClick={() => {
              if (t.name === "library") setLibraryVisit((n) => n + 1);
              setScreen({ name: t.name });
            }}
            aria-current={screen.name === t.name ? "page" : undefined}
            className={screen.name === t.name ? "font-semibold underline" : "text-gray-600"}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {screen.name === "today" && (
        <TodayStudy api={studyApi}>
          {(current) => (
            <LiveConversation
              key={current.id}
              studySessionId={current.id}
              api={conversationApi}
              onCall={(call) => {
                activeCall = call;
              }}
            />
          )}
        </TodayStudy>
      )}
      {/* Stays mounted between visits so the chosen page and search survive opening a source. */}
      <main hidden={screen.name !== "library"} className="mx-auto max-w-2xl p-8">
        <h1 className="mb-6 text-2xl font-bold">ライブラリ</h1>
        <Library
          key={libraryVisit}
          api={libraryApi}
          onOpenSource={openSource}
          onOpenUsage={(usage) => setScreen({ name: "usage", usage })}
        />
      </main>
      {screen.name === "usage" && (
        <main className="mx-auto max-w-2xl p-8">
          <button
            type="button"
            onClick={() => setScreen({ name: "library" })}
            className="mb-4 text-sm text-indigo-700"
          >
            ← ライブラリへ戻る
          </button>
          <UsageHistory api={usageHistoryApi} usage={screen.usage} onOpenSource={openSource} />
        </main>
      )}
      {screen.name === "source" && (
        <main className="mx-auto max-w-2xl p-8">
          <button
            type="button"
            onClick={() => setScreen({ name: "library" })}
            className="mb-4 text-sm text-indigo-700"
          >
            ← ライブラリへ戻る
          </button>
          <StudyHistory
            key={screen.highlightId}
            api={historyApi}
            date={screen.date}
            highlightId={screen.highlightId}
          />
        </main>
      )}
      {screen.name === "history" && (
        <main className="mx-auto max-w-2xl p-8">
          <h1 className="mb-6 text-2xl font-bold">学習履歴</h1>
          <StudyHistory api={historyApi} />
        </main>
      )}
      {screen.name === "settings" && (
        <main className="mx-auto max-w-2xl p-8">
          <h1 className="text-2xl font-bold">英会話の設定</h1>
          <ConversationSettingsForm api={settingsApi} />
          <h2 className="mt-8 mb-2 text-xl font-bold">送信履歴</h2>
          <SendHistory api={sendHistoryApi} />
        </main>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

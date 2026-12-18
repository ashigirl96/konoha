import type { LiveCall } from "@kotoha/conversation/browser";
import {
  type ConversationApi,
  ConversationSettingsForm,
  LiveConversation,
  type SettingsApi,
} from "@kotoha/conversation/ui";
import type { KnowledgeItem, KnowledgeSource, Usage } from "@kotoha/knowledge/contract";
import { Library, type LibraryApi } from "@kotoha/knowledge/ui";
import {
  PracticeBoard,
  type PracticeBoardApi,
  Review,
  UsageHistory,
  type UsageHistoryApi,
} from "@kotoha/learner/ui";
import type { DeletionScope, DeletionTarget } from "@kotoha/study/contract";
import {
  type PracticePlanApi,
  PracticePlanView,
  SendHistory,
  StudyHistory,
  TodayStudy,
  UsageRepair,
  type UsageRepairApi,
} from "@kotoha/study/ui";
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
  reanalyzeHeld: (sessionId: string) => rpc.request["study.reanalyzeHeld"]({ sessionId }),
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

const libraryApi: LibraryApi = {
  search: (kind, query) => rpc.request["library.search"]({ kind, query }),
  edit: (id, edit) => rpc.request["library.edit"]({ id, edit }),
  unprotect: (id, field) => rpc.request["library.unprotect"]({ id, field }),
  retractCorrection: (itemId, correction) =>
    rpc.request["study.retractCorrection"]({ itemId, correction }),
  deletionImpact: (itemId) => rpc.request["library.deletionImpact"]({ itemId }),
  delete: (itemId) => rpc.request["library.delete"]({ itemId }),
};

const usageHistoryApi: UsageHistoryApi = {
  history: (usageId) => rpc.request["learner.usageHistory"]({ usageId }),
  retract: (observationId) => rpc.request["learner.retract"]({ observationId }),
};

const usageRepairApi: UsageRepairApi = {
  parts: (usageId) => rpc.request["study.usageParts"]({ usageId }),
  unmerge: (mergeId) => rpc.request["study.unmergeUsage"]({ mergeId }),
  split: (usageId, split) => rpc.request["study.splitUsage"]({ usageId, split }),
};

const practiceApi: PracticeBoardApi = {
  board: () => rpc.request["learner.board"](),
  setStatus: (usageId, status) => rpc.request["learner.setStatus"]({ usageId, status }),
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
  startPractice: (sessionId) => rpc.request["study.startPractice"]({ sessionId }),
};

const practicePlanApi: PracticePlanApi = {
  get: () => rpc.request["study.practicePlan"](),
  regenerate: () => rpc.request["study.generatePracticePlan"](),
  exclude: (usageId) => rpc.request["study.excludeFromPracticePlan"]({ usageId }),
  edit: (text) => rpc.request["study.editPracticePlan"]({ text }),
  discardEdit: () => rpc.request["study.discardPracticePlanEdit"](),
};

const settingsApi: SettingsApi = {
  get: () => rpc.request["conversation.getSettings"](),
  save: (settings) => rpc.request["conversation.saveSettings"]({ settings }),
};

type Screen =
  | { name: "today" | "plan" | "library" | "practice" | "history" | "settings" }
  | { name: "source"; date: string; highlightId: string }
  | { name: "usage"; usage: Usage; from: "library" | "practice" }
  | { name: "review"; item: KnowledgeItem };

const tabs = [
  { name: "today", label: "今日の学習" },
  { name: "plan", label: "学習前提" },
  { name: "library", label: "ライブラリ" },
  { name: "practice", label: "練習中・定着済み" },
  { name: "history", label: "学習履歴" },
  { name: "settings", label: "設定" },
] as const;

function App() {
  const [screen, setScreen] = useState<Screen>({ name: "today" });
  const [libraryVisit, setLibraryVisit] = useState(0);
  const [usageChanges, setUsageChanges] = useState(0);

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
      {screen.name === "plan" && (
        <main className="mx-auto max-w-2xl p-8">
          <h1 className="mb-6 text-2xl font-bold">学習前提</h1>
          <PracticePlanView
            api={practicePlanApi}
            onStart={() =>
              void rpc.request["study.start"]().then(() => setScreen({ name: "today" }))
            }
          />
        </main>
      )}
      {/* Stays mounted between visits so the chosen page and search survive opening a source. */}
      <main hidden={screen.name !== "library"} className="mx-auto max-w-2xl p-8">
        <h1 className="mb-6 text-2xl font-bold">ライブラリ</h1>
        <Library
          key={libraryVisit}
          api={libraryApi}
          onOpenSource={openSource}
          onOpenUsage={(usage) => setScreen({ name: "usage", usage, from: "library" })}
          onReview={(item) => setScreen({ name: "review", item })}
        />
      </main>
      {screen.name === "practice" && (
        <main className="mx-auto max-w-2xl p-8">
          <h1 className="mb-6 text-2xl font-bold">練習中・定着済み</h1>
          <PracticeBoard
            api={practiceApi}
            onOpenUsage={(usage) => setScreen({ name: "usage", usage, from: "practice" })}
          />
        </main>
      )}
      {screen.name === "review" && (
        <main className="mx-auto max-w-2xl p-8">
          <button
            type="button"
            onClick={() => setScreen({ name: "library" })}
            className="mb-4 text-sm text-indigo-700"
          >
            ← ライブラリへ戻る
          </button>
          <Review
            key={screen.item.id}
            item={screen.item}
            onRate={(rating) => rpc.request["study.review"]({ itemId: screen.item.id, rating })}
          />
        </main>
      )}
      {screen.name === "usage" && (
        <main className="mx-auto max-w-2xl p-8">
          <button
            type="button"
            onClick={() => setScreen({ name: screen.from })}
            className="mb-4 text-sm text-indigo-700"
          >
            ← {screen.from === "library" ? "ライブラリ" : "練習中・定着済み"}へ戻る
          </button>
          <UsageHistory
            key={`${screen.usage.id}:${usageChanges}`}
            api={usageHistoryApi}
            usage={screen.usage}
            onOpenSource={openSource}
          />
          <UsageRepair
            key={screen.usage.id}
            api={usageRepairApi}
            usage={screen.usage}
            onChanged={() => setUsageChanges((n) => n + 1)}
            onOpenUsage={(usage) => setScreen({ ...screen, usage })}
          />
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

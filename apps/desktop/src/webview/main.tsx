import {
  type ConversationApi,
  ConversationSettingsForm,
  LiveConversation,
  type SettingsApi,
} from "@kotoha/conversation/ui";
import type { KnowledgeKind, KnowledgeSource } from "@kotoha/knowledge/contract";
import { Library } from "@kotoha/knowledge/ui";
import type { DailyNote } from "@kotoha/note/contract";
import { NoteBlocksView } from "@kotoha/note/ui";
import { TodayStudy } from "@kotoha/study/ui";
import { Electroview } from "electrobun/view";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

import { type AppRPC, maxRequestTime } from "../rpc";

const rpc = Electroview.defineRPC<AppRPC>({
  maxRequestTime,
  handlers: { requests: {}, messages: {} },
});
new Electroview({ rpc });

const studyApi = {
  start: () => rpc.request["study.start"](),
  history: () => rpc.request["study.history"](),
  openNote: (sessionId: string) => rpc.request["study.openNote"]({ sessionId }),
  saveNote: (sessionId: string, text: string) => rpc.request["study.saveNote"]({ sessionId, text }),
  finish: (sessionId: string) => rpc.request["study.finish"]({ sessionId }),
  analysisRun: (runId: string) => rpc.request["study.analysisRun"]({ runId }),
};

const libraryApi = {
  search: (kind: KnowledgeKind, query: string) => rpc.request["library.search"]({ kind, query }),
};

const conversationApi: ConversationApi = {
  hasApiKey: () => rpc.request["conversation.hasApiKey"](),
  setApiKey: (key) => rpc.request["conversation.setApiKey"]({ key }),
  connect: (studySessionId, offerSdp) =>
    rpc.request["conversation.connect"]({ studySessionId, offerSdp }),
  record: (connectionId, events) => rpc.request["conversation.record"]({ connectionId, events }),
  end: (connectionId) => rpc.request["conversation.end"]({ connectionId }),
  get: (studySessionId) => rpc.request["conversation.get"]({ studySessionId }),
};

const settingsApi: SettingsApi = {
  get: () => rpc.request["conversation.getSettings"](),
  save: (settings) => rpc.request["conversation.saveSettings"]({ settings }),
};

type Screen =
  | { name: "today" | "library" | "settings" }
  | { name: "source"; note: DailyNote; blockId: string };

const tabs = [
  { name: "today", label: "今日の学習" },
  { name: "library", label: "ライブラリ" },
  { name: "settings", label: "設定" },
] as const;

function App() {
  const [screen, setScreen] = useState<Screen>({ name: "today" });
  const [error, setError] = useState<string>();
  const [libraryVisit, setLibraryVisit] = useState(0);

  const openSource = ({ date, blockId }: KnowledgeSource) =>
    rpc.request["note.get"]({ date }).then(
      (note) => setScreen({ name: "source", note, blockId }),
      (e: unknown) => setError(String(e)),
    );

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
      {error && <p className="mx-auto max-w-2xl px-8 pt-4 text-red-600">{error}</p>}
      {screen.name === "today" && (
        <TodayStudy api={studyApi}>
          {(current) => (
            <LiveConversation key={current.id} studySessionId={current.id} api={conversationApi} />
          )}
        </TodayStudy>
      )}
      {/* Stays mounted between visits so the chosen page and search survive opening a source. */}
      <main hidden={screen.name !== "library"} className="mx-auto max-w-2xl p-8">
        <h1 className="mb-6 text-2xl font-bold">ライブラリ</h1>
        <Library key={libraryVisit} api={libraryApi} onOpenSource={openSource} />
      </main>
      {screen.name === "source" && (
        <main className="mx-auto max-w-2xl p-8">
          <button
            type="button"
            onClick={() => setScreen({ name: "library" })}
            className="mb-4 text-sm text-indigo-700"
          >
            ← ライブラリへ戻る
          </button>
          <h1 className="mb-4 text-xl font-bold">メモ（{screen.note.date}）</h1>
          <NoteBlocksView note={screen.note} highlightBlockId={screen.blockId} />
        </main>
      )}
      {screen.name === "settings" && (
        <main className="mx-auto max-w-2xl p-8">
          <h1 className="text-2xl font-bold">英会話の設定</h1>
          <ConversationSettingsForm api={settingsApi} />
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

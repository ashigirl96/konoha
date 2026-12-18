import {
  type ConversationApi,
  ConversationSettingsForm,
  LiveConversation,
  type SettingsApi,
} from "@kotoha/conversation/ui";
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

function App() {
  const [screen, setScreen] = useState<"today" | "settings">("today");
  return (
    <>
      <nav className="mx-auto flex max-w-2xl gap-4 px-8 pt-4 text-sm">
        {(["today", "settings"] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setScreen(s)}
            aria-current={screen === s ? "page" : undefined}
            className={screen === s ? "font-semibold underline" : "text-gray-600"}
          >
            {s === "today" ? "今日の学習" : "設定"}
          </button>
        ))}
      </nav>
      {screen === "today" ? (
        <TodayStudy api={studyApi}>
          {(current) => (
            <LiveConversation key={current.id} studySessionId={current.id} api={conversationApi} />
          )}
        </TodayStudy>
      ) : (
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

import { type ConversationApi, LiveConversation } from "@kotoha/conversation/ui";
import { TodayStudy } from "@kotoha/study/ui";
import { Electroview } from "electrobun/view";
import { StrictMode } from "react";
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

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TodayStudy api={studyApi}>
      {(current) => (
        <LiveConversation key={current.id} studySessionId={current.id} api={conversationApi} />
      )}
    </TodayStudy>
  </StrictMode>,
);

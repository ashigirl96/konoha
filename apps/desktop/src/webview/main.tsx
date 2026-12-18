import type { ConversationApi } from "@kotoha/conversation/ui";
import { LiveConversation } from "@kotoha/conversation/ui";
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
      {(active) => <LiveConversation studySessionId={active.id} api={conversationApi} />}
    </TodayStudy>
  </StrictMode>,
);

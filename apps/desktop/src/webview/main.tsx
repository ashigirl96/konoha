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

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TodayStudy api={studyApi} />
  </StrictMode>,
);

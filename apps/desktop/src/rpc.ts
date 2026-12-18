import type { DailyNote } from "@kotoha/note/contract";
import type { StudySession } from "@kotoha/study/contract";
import type { StudyService } from "@kotoha/study/server";
import type { RPCSchema } from "electrobun/rpc";

export type AppRPC = {
  bun: RPCSchema<{
    requests: {
      "study.start": { params: undefined; response: StudySession };
      "study.history": { params: undefined; response: StudySession[] };
      "study.openNote": { params: { sessionId: string }; response: DailyNote };
      "study.saveNote": { params: { sessionId: string; text: string }; response: DailyNote };
    };
  }>;
  webview: RPCSchema;
};

// Electrobun's default of 1000 ms is too short for disk and network work in the Host.
export const maxRequestTime = 30_000;

export function requestHandlers(study: StudyService) {
  return {
    "study.start": () => study.start(),
    "study.history": () => study.getHistory(),
    "study.openNote": ({ sessionId }: { sessionId: string }) => study.openNote(sessionId),
    "study.saveNote": ({ sessionId, text }: { sessionId: string; text: string }) =>
      study.saveNote(sessionId, text),
  };
}

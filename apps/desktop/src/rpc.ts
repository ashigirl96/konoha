import type { KnowledgeItem, KnowledgeKind } from "@kotoha/knowledge/contract";
import type { DailyNote } from "@kotoha/note/contract";
import type { AnalysisRun, StudySession } from "@kotoha/study/contract";
import type { RPCSchema } from "electrobun/rpc";

import type { bootstrap } from "./bun/bootstrap";

export type AppRPC = {
  bun: RPCSchema<{
    requests: {
      "study.start": { params: undefined; response: StudySession };
      "study.history": { params: undefined; response: StudySession[] };
      "study.openNote": { params: { sessionId: string }; response: DailyNote };
      "study.saveNote": { params: { sessionId: string; text: string }; response: DailyNote };
      "study.finish": { params: { sessionId: string }; response: AnalysisRun | null };
      "study.analysisRun": { params: { runId: string }; response: AnalysisRun };
      "library.search": {
        params: { kind: KnowledgeKind; query: string };
        response: KnowledgeItem[];
      };
      "note.get": { params: { date: string }; response: DailyNote };
    };
  }>;
  webview: RPCSchema;
};

// Electrobun's default of 1000 ms is too short for disk and network work in the Host.
export const maxRequestTime = 30_000;

export function requestHandlers({ study, knowledge, note }: ReturnType<typeof bootstrap>) {
  return {
    "study.start": () => study.start(),
    "study.history": () => study.getHistory(),
    "study.openNote": ({ sessionId }: { sessionId: string }) => study.openNote(sessionId),
    "study.saveNote": ({ sessionId, text }: { sessionId: string; text: string }) =>
      study.saveNote(sessionId, text),
    "study.finish": ({ sessionId }: { sessionId: string }) => study.finish(sessionId),
    "study.analysisRun": ({ runId }: { runId: string }) => study.getAnalysisRun(runId),
    "library.search": (params: { kind: KnowledgeKind; query: string }) => knowledge.search(params),
    "note.get": ({ date }: { date: string }) => note.get(date),
  };
}

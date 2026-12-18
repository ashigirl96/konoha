import type {
  ConversationSettings,
  ConversationView,
  RecordedEvent,
} from "@kotoha/conversation/contract";
import type { KnowledgeItem, KnowledgeKind, Usage } from "@kotoha/knowledge/contract";
import type {
  LabeledObservation,
  LearnerState,
  SelfAssessment,
  UsageStatus,
} from "@kotoha/learner/contract";
import type { DailyNote } from "@kotoha/note/contract";
import type {
  AnalysisRun,
  PracticePlan,
  PracticePlanState,
  PracticePlanText,
  StudyHistoryEntry,
  StudySession,
} from "@kotoha/study/contract";
import type { RPCSchema } from "electrobun/rpc";

import type { bootstrap } from "./bun/bootstrap";

export type AppRPC = {
  bun: RPCSchema<{
    requests: {
      "study.start": { params: undefined; response: StudySession };
      "study.history": { params: undefined; response: StudyHistoryEntry[] };
      "study.openNote": { params: { sessionId: string }; response: DailyNote };
      "study.saveNote": { params: { sessionId: string; text: string }; response: DailyNote };
      "study.finish": { params: { sessionId: string }; response: AnalysisRun | null };
      "study.retry": { params: { runId: string }; response: AnalysisRun };
      "study.review": { params: { itemId: string; rating: SelfAssessment }; response: void };
      "study.practicePlan": { params: undefined; response: PracticePlanState };
      "study.generatePracticePlan": { params: undefined; response: PracticePlan };
      "study.excludeFromPracticePlan": { params: { usageId: string }; response: PracticePlan };
      "study.editPracticePlan": { params: { text: PracticePlanText }; response: PracticePlan };
      "study.discardPracticePlanEdit": { params: undefined; response: void };
      "study.startPractice": { params: { sessionId: string }; response: string | null };
      "library.search": {
        params: { kind: KnowledgeKind; query: string };
        response: KnowledgeItem[];
      };
      "learner.usageHistory": {
        params: { usageId: string };
        response: { state: LearnerState; observations: LabeledObservation[] };
      };
      "learner.board": {
        params: undefined;
        response: { usage: Usage; state: LearnerState }[];
      };
      "learner.setStatus": {
        params: { usageId: string; status: UsageStatus | null };
        response: void;
      };
      "note.get": { params: { date: string }; response: DailyNote };
      "conversation.hasApiKey": { params: undefined; response: boolean };
      "conversation.setApiKey": { params: { key: string }; response: void };
      "conversation.getSettings": { params: undefined; response: ConversationSettings };
      "conversation.saveSettings": { params: { settings: ConversationSettings }; response: void };
      "conversation.connect": {
        params: { studySessionId: string; offerSdp: string };
        response: { connectionId: string; answerSdp: string };
      };
      "conversation.record": {
        params: { connectionId: string; events: RecordedEvent[] };
        response: void;
      };
      "conversation.end": { params: { connectionId: string }; response: void };
      "conversation.get": {
        params: { studySessionId: string };
        response: ConversationView | null;
      };
      "conversation.setBookmark": { params: { utteranceId: string; on: boolean }; response: void };
    };
  }>;
  webview: RPCSchema;
};

// Electrobun's default of 1000 ms is too short for disk and network work in the Host.
export const maxRequestTime = 30_000;

export function requestHandlers({
  study,
  knowledge,
  learner,
  note,
  conversation,
}: ReturnType<typeof bootstrap>) {
  return {
    "study.start": () => study.start(),
    "study.history": () => study.getHistory(),
    "study.openNote": ({ sessionId }: { sessionId: string }) => study.openNote(sessionId),
    "study.saveNote": ({ sessionId, text }: { sessionId: string; text: string }) =>
      study.saveNote(sessionId, text),
    "study.finish": ({ sessionId }: { sessionId: string }) => study.finish(sessionId),
    "study.retry": ({ runId }: { runId: string }) => study.retry(runId),
    "study.review": ({ itemId, rating }: { itemId: string; rating: SelfAssessment }) =>
      study.review(itemId, rating),
    "study.practicePlan": () => study.getPracticePlan(),
    "study.generatePracticePlan": () => study.generatePracticePlan(),
    "study.excludeFromPracticePlan": ({ usageId }: { usageId: string }) =>
      study.excludeFromPracticePlan(usageId),
    "study.editPracticePlan": ({ text }: { text: PracticePlanText }) =>
      study.editPracticePlan(text),
    "study.discardPracticePlanEdit": () => study.discardPracticePlanEdit(),
    "study.startPractice": ({ sessionId }: { sessionId: string }) => study.startPractice(sessionId),
    "library.search": (params: { kind: KnowledgeKind; query: string }) => knowledge.search(params),
    "learner.usageHistory": ({ usageId }: { usageId: string }) => ({
      state: learner.state(usageId),
      observations: learner.history(usageId),
    }),
    "learner.board": () => {
      const board = learner.board();
      const usages = new Map(knowledge.usages(board.map((s) => s.usageId)).map((u) => [u.id, u]));
      return board.flatMap(({ usageId, ...state }) => {
        const usage = usages.get(usageId);
        return usage ? [{ usage, state }] : [];
      });
    },
    "learner.setStatus": ({ usageId, status }: { usageId: string; status: UsageStatus | null }) =>
      learner.setStatus(usageId, status),
    "note.get": ({ date }: { date: string }) => note.get(date),
    "conversation.hasApiKey": () => conversation.hasApiKey(),
    "conversation.setApiKey": ({ key }: { key: string }) => conversation.setApiKey(key),
    "conversation.getSettings": () => conversation.getSettings(),
    "conversation.saveSettings": ({ settings }: { settings: unknown }) =>
      conversation.saveSettings(settings),
    "conversation.connect": (p: { studySessionId: string; offerSdp: string }) =>
      conversation.connect(p.studySessionId, p.offerSdp),
    "conversation.record": (p: { connectionId: string; events: unknown[] }) =>
      conversation.record(p.connectionId, p.events),
    "conversation.end": ({ connectionId }: { connectionId: string }) =>
      conversation.end(connectionId),
    "conversation.get": ({ studySessionId }: { studySessionId: string }) =>
      conversation.get(studySessionId) ?? null,
    "conversation.setBookmark": ({ utteranceId, on }: { utteranceId: string; on: boolean }) =>
      conversation.setBookmark(utteranceId, on),
  };
}

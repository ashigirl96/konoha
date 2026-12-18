import type {
  ConversationSettings,
  ConversationView,
  RecordedEvent,
} from "@kotoha/conversation/contract";
import {
  Correction,
  EditableField,
  type KnowledgeEdit,
  type KnowledgeItem,
  type KnowledgeKind,
  type Usage,
} from "@kotoha/knowledge/contract";
import type {
  LabeledObservation,
  LearnerState,
  SelfAssessment,
  UsageStatus,
} from "@kotoha/learner/contract";
import type { DailyNote } from "@kotoha/note/contract";
import type {
  AnalysisRun,
  DeletionImpact,
  DeletionScope,
  DeletionTarget,
  ExternalSend,
  PracticePlan,
  PracticePlanState,
  PracticePlanText,
  SplitOutcome,
  StudyHistoryEntry,
  StudySession,
  UsageParts,
  UsageSplit,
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
      "study.reanalyzeHeld": { params: { sessionId: string }; response: AnalysisRun | null };
      "study.retractCorrection": {
        params: { itemId: string; correction: Correction };
        response: void;
      };
      "library.edit": { params: { id: string; edit: KnowledgeEdit }; response: KnowledgeItem };
      "library.unprotect": {
        params: { id: string; field: EditableField };
        response: KnowledgeItem;
      };
      "learner.retract": { params: { observationId: string }; response: void };
      "study.deletionImpact": {
        params: { target: DeletionTarget; scope?: DeletionScope };
        response: DeletionImpact;
      };
      "study.delete": {
        params: { target: DeletionTarget; scope?: DeletionScope };
        response: DeletionImpact;
      };
      "study.sends": { params: undefined; response: ExternalSend[] };
      "study.deleteSends": { params: { ids: string[] }; response: void };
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
      "library.deletionImpact": {
        params: { itemId: string };
        response: { sources: number; usages: number };
      };
      "library.delete": { params: { itemId: string }; response: void };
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
      "study.usageParts": { params: { usageId: string }; response: UsageParts };
      "study.unmergeUsage": { params: { mergeId: string }; response: void };
      "study.splitUsage": {
        params: { usageId: string; split: UsageSplit };
        response: SplitOutcome;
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
    "study.reanalyzeHeld": ({ sessionId }: { sessionId: string }) => study.reanalyzeHeld(sessionId),
    "study.retractCorrection": (p: { itemId: string; correction: unknown }) =>
      study.retractCorrection(p.itemId, Correction.parse(p.correction)),
    "library.edit": ({ id, edit }: { id: string; edit: unknown }) => knowledge.edit(id, edit),
    "library.unprotect": ({ id, field }: { id: string; field: unknown }) =>
      knowledge.unprotect(id, EditableField.parse(field)),
    "learner.retract": ({ observationId }: { observationId: string }) =>
      learner.retract(observationId),
    "study.deletionImpact": (p: { target: DeletionTarget; scope?: DeletionScope }) =>
      study.deletionImpact(p.target, p.scope),
    "study.delete": (p: { target: DeletionTarget; scope?: DeletionScope }) =>
      study.delete(p.target, p.scope),
    "study.sends": () => study.sends(),
    "study.deleteSends": ({ ids }: { ids: string[] }) => study.deleteSends(ids),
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
    "library.deletionImpact": ({ itemId }: { itemId: string }) =>
      knowledge.itemDeletionImpact(itemId),
    "library.delete": ({ itemId }: { itemId: string }) => knowledge.deleteItem(itemId),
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
    "study.usageParts": ({ usageId }: { usageId: string }) => study.usageParts(usageId),
    "study.unmergeUsage": ({ mergeId }: { mergeId: string }) => study.unmergeUsage(mergeId),
    "study.splitUsage": ({ usageId, split }: { usageId: string; split: unknown }) =>
      study.splitUsage(usageId, split),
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
    // Through study, so a line already analyzed is reviewed again around its new star.
    "conversation.setBookmark": ({ utteranceId, on }: { utteranceId: string; on: boolean }) => {
      study.setBookmark(utteranceId, on);
    },
  };
}

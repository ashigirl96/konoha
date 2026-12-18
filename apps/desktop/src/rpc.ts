import type {
  ConversationSettings,
  ConversationView,
  RecordedEvent,
} from "@kotoha/conversation/contract";
import type { ConversationService } from "@kotoha/conversation/server";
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
    };
  }>;
  webview: RPCSchema;
};

// Electrobun's default of 1000 ms is too short for disk and network work in the Host.
export const maxRequestTime = 30_000;

export function requestHandlers({
  study,
  conversation,
}: {
  study: StudyService;
  conversation: ConversationService;
}) {
  return {
    "study.start": () => study.start(),
    "study.history": () => study.getHistory(),
    "study.openNote": ({ sessionId }: { sessionId: string }) => study.openNote(sessionId),
    "study.saveNote": ({ sessionId, text }: { sessionId: string; text: string }) =>
      study.saveNote(sessionId, text),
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
  };
}

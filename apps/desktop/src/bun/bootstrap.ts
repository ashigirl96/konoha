import { dirname, join } from "node:path";

import type { LearningAnalyzer } from "@kotoha/analysis/contract";
import { ClaudeAnalyzer } from "@kotoha/analysis/server";
import {
  ConversationService,
  type CreateLiveSession,
  type SecretStore,
} from "@kotoha/conversation/server";
import { KnowledgeService } from "@kotoha/knowledge/server";
import { LearnerService } from "@kotoha/learner/server";
import { NoteService } from "@kotoha/note/server";
import { StudyService, type WritePracticePlan } from "@kotoha/study/server";

import { type MigrationOwner, openDatabase } from "./database";

export function bootstrap(
  dbPath: string,
  options: {
    now?: () => Date;
    migrationsFolderOf?: (owner: MigrationOwner) => string;
    analyzer?: LearningAnalyzer;
    secrets?: SecretStore;
    // The packaged app ships its own claude binary; elsewhere the SDK finds the installed one.
    claudePath?: string;
    createLiveSession?: CreateLiveSession;
    writePracticePlan?: WritePracticePlan;
  } = {},
) {
  const db = openDatabase(dbPath, options.migrationsFolderOf);
  const note = new NoteService(db);
  const knowledge = new KnowledgeService(db);
  const learner = new LearnerService(db, options.now);
  const secrets = options.secrets ?? Bun.secrets;
  const analyzer =
    options.analyzer ??
    new ClaudeAnalyzer({
      secrets,
      configDir: join(dirname(dbPath), "claude"),
      claudePath: options.claudePath,
    });
  const conversation = new ConversationService(
    db,
    secrets,
    options.createLiveSession,
    options.now,
    (studySessionId) => study.recordLiveSession(studySessionId),
  );
  const study = new StudyService(
    db,
    note,
    knowledge,
    learner,
    conversation,
    analyzer,
    options.now,
    options.writePracticePlan,
  );
  return {
    study,
    note,
    knowledge,
    learner,
    conversation,
    close: () => db.$client.close(),
  };
}

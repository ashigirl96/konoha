import type { LearningAnalyzer } from "@kotoha/analysis/contract";
import { KnowledgeService } from "@kotoha/knowledge/server";
import { NoteService } from "@kotoha/note/server";
import { StudyService } from "@kotoha/study/server";

import { type MigrationOwner, openDatabase } from "./database";

// shortcut: every analysis fails until the Claude-backed analyzer lands; pass it from main.ts then.
const unavailableAnalyzer: LearningAnalyzer = {
  analyze: () => Promise.reject(new Error("LearningAnalyzer is not available yet")),
};

export function bootstrap(
  dbPath: string,
  options: {
    now?: () => Date;
    migrationsFolderOf?: (owner: MigrationOwner) => string;
    analyzer?: LearningAnalyzer;
  } = {},
) {
  const db = openDatabase(dbPath, options.migrationsFolderOf);
  const note = new NoteService(db);
  const knowledge = new KnowledgeService(db);
  const analyzer = options.analyzer ?? unavailableAnalyzer;
  return {
    study: new StudyService(db, note, knowledge, analyzer, options.now),
    note,
    knowledge,
    close: () => db.$client.close(),
  };
}

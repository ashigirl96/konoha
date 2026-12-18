import {
  ConversationService,
  type CreateLiveSession,
  type SecretStore,
} from "@kotoha/conversation/server";
import { NoteService } from "@kotoha/note/server";
import { StudyService } from "@kotoha/study/server";

import { type MigrationOwner, openDatabase } from "./database";

export function bootstrap(
  dbPath: string,
  options: {
    now?: () => Date;
    migrationsFolderOf?: (owner: MigrationOwner) => string;
    secrets?: SecretStore;
    createLiveSession?: CreateLiveSession;
  } = {},
) {
  const db = openDatabase(dbPath, options.migrationsFolderOf);
  return {
    study: new StudyService(db, new NoteService(db), options.now),
    conversation: new ConversationService(
      db,
      options.secrets,
      options.createLiveSession,
      options.now,
    ),
    close: () => db.$client.close(),
  };
}

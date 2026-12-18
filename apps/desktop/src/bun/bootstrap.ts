import { StudyService } from "@kotoha/study/server";

import { type MigrationOwner, openDatabase } from "./database";

export function bootstrap(
  dbPath: string,
  options: { now?: () => Date; migrationsFolderOf?: (owner: MigrationOwner) => string } = {},
) {
  const db = openDatabase(dbPath, options.migrationsFolderOf);
  return { study: new StudyService(db, options.now), close: () => db.$client.close() };
}

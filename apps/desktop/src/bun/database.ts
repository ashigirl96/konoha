import { Database } from "bun:sqlite";

import { migrationsFolder as conversation } from "@kotoha/conversation/server";
import { migrationsFolder as knowledge } from "@kotoha/knowledge/server";
import { migrationsFolder as learner } from "@kotoha/learner/server";
import { migrationsFolder as note } from "@kotoha/note/server";
import { migrationsFolder as study } from "@kotoha/study/server";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

// Owners of tables that others reference come first.
const sourceMigrations = { note, knowledge, learner, conversation, study };
export type MigrationOwner = keyof typeof sourceMigrations;

export function openDatabase(
  path: string,
  migrationsFolderOf: (owner: MigrationOwner) => string = (owner) => sourceMigrations[owner],
) {
  const sqlite = new Database(path, { create: true, strict: true });
  sqlite.run("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const db = drizzle({ client: sqlite });
  for (const owner of Object.keys(sourceMigrations) as MigrationOwner[]) {
    migrate(db, {
      migrationsFolder: migrationsFolderOf(owner),
      migrationsTable: `__drizzle_migrations_${owner}`,
    });
  }
  return db;
}

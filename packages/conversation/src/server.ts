import { fileURLToPath } from "node:url";

export const migrationsFolder = fileURLToPath(
  new URL("../migrations/conversation", import.meta.url),
);

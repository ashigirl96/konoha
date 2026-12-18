import { fileURLToPath } from "node:url";

export const migrationsFolder = fileURLToPath(new URL("../migrations/knowledge", import.meta.url));

import { fileURLToPath } from "node:url";

export const migrationsFolder = fileURLToPath(new URL("../migrations/learner", import.meta.url));

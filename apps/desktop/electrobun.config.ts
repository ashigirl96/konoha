import { relative } from "node:path";

import type { ElectrobunConfig } from "electrobun";

const migrationOwners = ["note", "knowledge", "learner", "conversation", "study"];
// The Agent SDK spawns this native binary; Hutch builds for the host only, so take the host's one.
const agentSdk = Bun.resolveSync(
  "@anthropic-ai/claude-agent-sdk",
  `${import.meta.dir}/../../packages/analysis`,
);
const claude = Bun.resolveSync(
  `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`,
  agentSdk,
);

export default {
  app: { name: "Kotoha", identifier: "dev.kotoha.app", version: "0.0.1" },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/bun/main.ts" },
    // The main process is bundled into one file, so migrations and the claude binary ship as resources.
    copy: {
      [relative(import.meta.dir, claude)]: "bin/claude",
      "dist/index.html": "views/mainview/index.html",
      "dist/assets": "views/mainview/assets",
      ...Object.fromEntries(
        migrationOwners.map((o) => [`../../packages/${o}/migrations/${o}`, `migrations/${o}`]),
      ),
    },
    watchIgnore: ["dist/**"],
    mac: { bundleCEF: false },
  },
  runtime: { exitOnLastWindowClosed: true },
} satisfies ElectrobunConfig;

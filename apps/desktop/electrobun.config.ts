import type { ElectrobunConfig } from "electrobun";

const migrationOwners = ["note", "knowledge", "learner", "conversation", "study"];

export default {
  app: { name: "Kotoha", identifier: "dev.kotoha.app", version: "0.0.1" },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/bun/main.ts" },
    // The main process is bundled into one file, so migrations must ship as resources.
    copy: {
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

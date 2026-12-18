import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { BrowserView, BrowserWindow, PATHS, Utils } from "electrobun/main";

import { type AppRPC, maxRequestTime, requestHandlers } from "../rpc";
import { bootstrap } from "./bootstrap";

mkdirSync(Utils.paths.userData, { recursive: true });
const services = bootstrap(join(Utils.paths.userData, "kotoha.sqlite"), {
  migrationsFolderOf: (owner) => join(PATHS.RESOURCES_FOLDER, "app/migrations", owner),
});

const rpc = BrowserView.defineRPC<AppRPC>({
  maxRequestTime,
  handlers: { requests: requestHandlers(services), messages: {} },
});

new BrowserWindow({
  title: "Kotoha",
  url: "views://mainview/index.html",
  frame: { width: 1100, height: 760, x: 200, y: 120 },
  rpc,
});

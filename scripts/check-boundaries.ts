import { dirname, relative, resolve } from "node:path";

import { Glob } from "bun";

const root = resolve(import.meta.dir, "..");
const apps = ["desktop"];
const allowedDeps: Record<string, string[]> = {
  study: ["conversation", "note", "analysis", "learner", "knowledge"],
};
// Entries may be a single file (src/ui.tsx) or a folder (src/ui/).
const webviewFile =
  /^(apps\/desktop\/src\/webview\/|packages\/[^/]+\/src\/(ui|browser)(\/|\.tsx?$))/;
const bunOnly = ["@anthropic-ai/claude-agent-sdk", "bun:", "drizzle-orm", "openai"];

type Target = { area: "apps" | "packages"; name: string; subpath: string };

function locate(file: string, spec: string): Target | undefined {
  if (spec.startsWith("@kotoha/")) {
    const [name = "", ...rest] = spec.slice("@kotoha/".length).split("/");
    return { area: apps.includes(name) ? "apps" : "packages", name, subpath: rest.join("/") };
  }
  if (!spec.startsWith(".")) return undefined;
  const [area, name = "", ...rest] = relative(root, resolve(root, dirname(file), spec)).split("/");
  return area === "apps" || area === "packages"
    ? { area, name, subpath: rest.join("/") }
    : undefined;
}

const transpiler = new Bun.Transpiler({ loader: "tsx" });
const errors: string[] = [];

for await (const file of new Glob("{apps,packages}/*/src/**/*.{ts,tsx}").scan(root)) {
  const [area, owner = ""] = file.split("/");
  const isWebview = webviewFile.test(file);
  // scanImports omits type-only imports, so type dependencies (learner -> knowledge ids) pass by construction.
  for (const { path: spec } of transpiler.scanImports(await Bun.file(`${root}/${file}`).text())) {
    const fail = (why: string) => errors.push(`${file}: "${spec}" ${why}`);
    if (isWebview && bunOnly.some((p) => spec.startsWith(p)))
      fail("is Bun-only and cannot be used from the WebView");
    const target = locate(file, spec);
    if (!target) continue;
    const internal = target.name === owner && target.area === area;
    if (area === "packages" && target.area === "apps") fail("packages must not import apps");
    if (!internal && target.subpath.startsWith("src"))
      fail("reaches into another package's src; use its exports entry");
    if (
      area === "packages" &&
      target.area === "packages" &&
      !internal &&
      !allowedDeps[owner]?.includes(target.name)
    )
      fail(`${owner} may not depend on ${target.name}`);
    if (isWebview && /^(src\/)?(server|schema|bun)(\/|\.ts$|$)/.test(target.subpath))
      fail("WebView may only use /contract, /ui, /browser");
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}

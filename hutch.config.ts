// @hutch cli=0.31.0 cottontail=0.7.3
// Run the scripts from apps/desktop: Electrobun treats the cwd as the app root.
export default {
  packageManager: "bun",
  electrobun: { version: "2.0.8" },
  scripts: {
    dev: "hutch electrobun prepare && bunx vite build && hutch electrobun dev --watch",
    hmr: "hutch electrobun prepare && bunx vite --port 5173",
    build: "hutch electrobun prepare && bunx vite build && hutch electrobun build --env=stable",
  },
};

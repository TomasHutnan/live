// Bundles the server and the browser code. Everything lands in dist/.
import { copyFileSync, mkdirSync } from "node:fs";
import { build } from "esbuild";

await build({
  entryPoints: { server: "src/server/index.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  sourcemap: true,
  logLevel: "warning",
});

await build({
  entryPoints: {
    "live-client": "src/client/live-client.ts",
    "export-runtime": "src/client/export-runtime.ts",
    dashboard: "src/client/dashboard.ts",
  },
  outdir: "dist/public",
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2021", "safari15"],
  loader: { ".css": "text" },
  logLevel: "warning",
});

// PDF decks. The renderer and the pdf.js worker are assets, so a change reaches
// decks already uploaded; the server also embeds a copy in each one for the export.
await build({
  entryPoints: {
    "pdf-deck": "src/client/pdf-deck.ts",
    "pdf.worker": "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
  },
  outdir: "dist/public",
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2021", "safari15"],
  logLevel: "error",
});
mkdirSync("dist/pdf", { recursive: true });
copyFileSync("node_modules/reveal.js/dist/reveal.js", "dist/pdf/reveal.js");
copyFileSync("node_modules/reveal.js/dist/reveal.css", "dist/pdf/reveal.css");

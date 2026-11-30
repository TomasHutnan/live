import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { jsonForScript } from "./inject.ts";

/** Width of a PDF deck's slides, in slide coordinates. The height follows the first page. */
export const PDF_SLIDE_WIDTH = 1280;

export interface PdfAssets {
  reveal: string;
  revealCss: string;
  runtime: string;
  worker: string;
}

export interface PdfInfo {
  pages: number;
  /** First page, in PDF points. */
  width: number;
  height: number;
  title?: string;
}

export const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString("latin1") === "%PDF-";

/** Files the build puts in dist/pdf and dist/public. Read on first use, since most decks are HTML. */
let cached: PdfAssets | undefined;
export function pdfAssets(dir = join(dirname(fileURLToPath(import.meta.url)), "pdf")): PdfAssets {
  cached ??= {
    reveal: readFileSync(join(dir, "reveal.js"), "utf8"),
    revealCss: readFileSync(join(dir, "reveal.css"), "utf8"),
    runtime: readFileSync(join(dir, "..", "public", "pdf-deck.js"), "utf8"),
    worker: readFileSync(join(dir, "..", "public", "pdf.worker.js"), "utf8"),
  };
  return cached;
}

/** Reads the page count, page size and title. Throws on anything pdf.js can't open. */
export async function inspectPdf(bytes: Buffer): Promise<PdfInfo> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), useWasm: false, useWorkerFetch: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    const meta = await doc.getMetadata().catch(() => undefined);
    const raw = (meta?.info as { Title?: unknown } | undefined)?.Title;
    const title = typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
    return { pages: doc.numPages, width, height, title };
  } finally {
    await task.destroy();
  }
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * A self-contained reveal.js deck around the PDF: one empty section per page,
 * drawn by pdf.js when it comes near. Everything else in the service then
 * treats it like any HTML deck, the export included.
 *
 * Scripts travel as JSON strings and run from a script element made at load,
 * so nothing in them can close the tag they sit in.
 */
export function pdfDeckHtml(bytes: Buffer, info: PdfInfo, title: string, assets: PdfAssets): string {
  const height = Math.round((PDF_SLIDE_WIDTH * info.height) / info.width);
  const sections = Array.from(
    { length: info.pages },
    (_, i) => `<section class="live-pdf-page" data-live-page="${i + 1}" aria-label="Page ${i + 1}"></section>`,
  ).join("\n");
  const config = {
    width: PDF_SLIDE_WIDTH,
    height,
    margin: 0,
    center: false,
    controls: true,
    progress: true,
    slideNumber: "c/t",
    transition: "none",
    backgroundTransition: "none",
    hash: false,
  };
  return `<!doctype html>
<html lang="">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${assets.revealCss.replace(/<\/style/gi, "<\\/style")}</style>
<style>
html, body { margin: 0; height: 100%; background: #fff; }
.reveal .slides > section.live-pdf-page { padding: 0; height: 100%; }
.live-pdf-page canvas { display: block; width: 100%; height: 100%; object-fit: contain; }
</style>
</head>
<body>
<div class="reveal"><div class="slides">
${sections}
</div></div>
<script type="application/json" id="live-pdf-reveal">${jsonForScript(assets.reveal)}</script>
<script type="application/json" id="live-pdf-runtime">${jsonForScript(assets.runtime)}</script>
<script type="application/json" id="live-pdf-worker">${jsonForScript(assets.worker)}</script>
<script type="text/plain" id="live-pdf-data">${bytes.toString("base64")}</script>
<script>
(function () {
  function run(id) {
    var script = document.createElement("script");
    script.textContent = JSON.parse(document.getElementById(id).textContent);
    document.head.appendChild(script);
  }
  run("live-pdf-reveal");
  Reveal.initialize(${jsonForScript(config)});
  // The server's renderer, so fixes reach this deck. Offline, as an export, the copy inside it.
  var renderer = document.createElement("script");
  renderer.src = "/assets/pdf-deck.js";
  // Also when something answered but it wasn't the renderer, as on a host that
  // sends a page for every address.
  renderer.onerror = function () { run("live-pdf-runtime"); };
  renderer.onload = function () { if (!window.liveDeck) run("live-pdf-runtime"); };
  document.head.appendChild(renderer);
})();
</script>
</body>
</html>
`;
}

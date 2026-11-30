// Runs inside a deck made from a PDF (see src/server/pdf.ts). Each section is
// one page; pdf.js draws the pages near the current one onto canvases and
// drops the rest, because a phone can't hold a canvas for every page.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import "./deck-bridge.ts";
import { type RevealApi, whenReady } from "./reveal.ts";

/** Pages kept drawn on each side of the current one. */
const KEEP = 2;
/** iOS refuses canvases much larger than this many pixels. */
const MAX_PIXELS = 4096 * 4096;

const reveal = window.Reveal as RevealApi & { getScale(): number };

function readJson(id: string): string {
  return JSON.parse(document.getElementById(id)!.textContent!) as string;
}

function readBytes(): Uint8Array {
  const binary = atob(document.getElementById("live-pdf-data")!.textContent!.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Loaded from the server, the worker comes from there too, so the two versions
// always match. The copy inside the deck brings its own.
const fromServer = !!(document.currentScript as HTMLScriptElement | null)?.src;
GlobalWorkerOptions.workerPort = new Worker(
  fromServer
    ? "/assets/pdf.worker.js"
    : URL.createObjectURL(new Blob([readJson("live-pdf-worker")], { type: "text/javascript" })),
);
const loading = getDocument({ data: readBytes(), useWasm: false, useWorkerFetch: false }).promise;

interface Drawn {
  canvas?: HTMLCanvasElement;
  /** Device pixels across the canvas, to know when a resize needs a sharper copy. */
  pixels: number;
  task?: RenderTask;
  busy: boolean;
  /** A sharper copy was wanted while one was being drawn. */
  again: boolean;
}
/** Pages drawn or being drawn. Leaving this map is how a drop cancels a draw. */
const drawn = new Map<HTMLElement, Drawn>();

/** Device pixels the slide takes up across the screen now. */
function wantedWidth(): number {
  const { width } = reveal.getConfig();
  return Math.ceil((width as number) * reveal.getScale() * Math.min(window.devicePixelRatio || 1, 3));
}

/** Frees a canvas's pixels at once: Safari keeps them until collection otherwise. */
function release(canvas: HTMLCanvasElement | undefined): void {
  if (!canvas) return;
  canvas.width = canvas.height = 0;
  canvas.remove();
}

async function draw(doc: PDFDocumentProxy, section: HTMLElement): Promise<void> {
  const want = wantedWidth();
  let entry = drawn.get(section);
  if (entry?.busy) {
    entry.again ||= entry.pixels < want;
    return;
  }
  if (entry && entry.pixels >= want) return;
  if (!entry) {
    entry = { pixels: 0, busy: false, again: false };
    drawn.set(section, entry);
  }
  entry.busy = true;
  // Always a new canvas, swapped in when done, so a sharper copy never flashes blank.
  let target: HTMLCanvasElement | undefined;
  try {
    const page = await doc.getPage(Number(section.dataset.livePage));
    if (drawn.get(section) !== entry) return;
    const base = page.getViewport({ scale: 1 });
    const { width, height } = reveal.getConfig() as { width: number; height: number };
    // The page fits the slide box, as object-fit: contain will show it.
    const fit = Math.min(width / base.width, height / base.height);
    let scale = (want / width) * fit;
    const area = base.width * base.height * scale * scale;
    if (area > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / area);
    const viewport = page.getViewport({ scale });
    target = document.createElement("canvas");
    target.width = Math.floor(viewport.width);
    target.height = Math.floor(viewport.height);
    entry.task = page.render({ canvas: target, viewport });
    await entry.task.promise;
    if (drawn.get(section) !== entry) return;
    if (entry.canvas) {
      section.replaceChild(target, entry.canvas);
      release(entry.canvas);
    } else {
      section.append(target);
    }
    entry.canvas = target;
    entry.pixels = want;
    target = undefined;
  } catch {
    // Cancelled by a drop, or a page pdf.js can't draw: the slide stays as it was.
  } finally {
    release(target);
    entry.busy = false;
    entry.task = undefined;
    if (entry.again && drawn.get(section) === entry) {
      entry.again = false;
      void draw(doc, section);
    }
  }
}

function drop(section: HTMLElement): void {
  const entry = drawn.get(section);
  if (!entry) return;
  drawn.delete(section);
  entry.task?.cancel();
  release(entry.canvas);
}

function update(doc: PDFDocumentProxy): void {
  const slides = reveal.getSlides();
  const current = slides.indexOf(reveal.getCurrentSlide());
  slides.forEach((section, index) => {
    if (Math.abs(index - current) <= KEEP) void draw(doc, section);
    else drop(section);
  });
}

/** Thumbnails are drawn one at a time, so a fast flick doesn't start dozens at once. */
let thumbnails: Promise<unknown> = Promise.resolve();
/** Even a very tall page stays a small picture. */
const MAX_THUMB_PIXELS = 512 * 512;

// Thumbnails for the controls' slide strip, which keeps them as images.
window.liveDeck = {
  thumbnail(section, width) {
    const next = thumbnails.then(async () => {
      const doc = await loading;
      const page = await doc.getPage(Number(section.dataset.livePage));
      const base = page.getViewport({ scale: 1 });
      let scale = width / base.width;
      const area = base.width * base.height * scale * scale;
      if (area > MAX_THUMB_PIXELS) scale *= Math.sqrt(MAX_THUMB_PIXELS / area);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
      } catch (error) {
        canvas.width = canvas.height = 0;
        throw error;
      }
      return canvas;
    });
    thumbnails = next.catch(() => {});
    return next;
  },
};

whenReady(reveal, () => {
  void loading.then((doc) => {
    let queued = false;
    const later = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        update(doc);
      });
    };
    for (const event of ["slidechanged", "resize", "overviewshown"]) reveal.on(event, later);
    window.addEventListener("resize", later);
    update(doc);
  });
});

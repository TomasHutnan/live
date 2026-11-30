// Runs inside a deck made from a PDF (see src/server/pdf.ts). Each section is
// one page; pdf.js draws the pages near the current one onto canvases and
// drops the rest, because a phone can't hold a canvas for every page.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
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

const workerUrl = URL.createObjectURL(new Blob([readJson("live-pdf-worker")], { type: "text/javascript" }));
GlobalWorkerOptions.workerPort = new Worker(workerUrl);
const loading = getDocument({ data: readBytes(), useWasm: false, useWorkerFetch: false }).promise;

interface Drawn {
  canvas: HTMLCanvasElement;
  /** Device pixels across the canvas, to know when a resize needs a sharper copy. */
  pixels: number;
  task?: RenderTask;
}
const drawn = new Map<HTMLElement, Drawn>();

/** Device pixels the slide takes up across the screen now. */
function wantedWidth(): number {
  const { width } = reveal.getConfig();
  return Math.ceil((width as number) * reveal.getScale() * Math.min(window.devicePixelRatio || 1, 3));
}

async function draw(doc: PDFDocumentProxy, section: HTMLElement): Promise<void> {
  const want = wantedWidth();
  const known = drawn.get(section);
  if (known && (known.task || known.pixels >= want)) return;

  const page = await doc.getPage(Number(section.dataset.livePage));
  const base = page.getViewport({ scale: 1 });
  const { width, height } = reveal.getConfig() as { width: number; height: number };
  // The page fits the slide box, as object-fit: contain will show it.
  const fit = Math.min(width / base.width, height / base.height);
  let scale = (want / width) * fit;
  const area = base.width * base.height * scale * scale;
  if (area > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / area);
  const viewport = page.getViewport({ scale });

  const canvas = known?.canvas ?? document.createElement("canvas");
  const entry: Drawn = { canvas, pixels: want };
  drawn.set(section, entry);
  // Draw off to the side, then swap, so a sharper copy never flashes blank.
  const target = known ? document.createElement("canvas") : canvas;
  target.width = Math.floor(viewport.width);
  target.height = Math.floor(viewport.height);
  if (!known) section.append(canvas);
  entry.task = page.render({ canvas: target, viewport });
  try {
    await entry.task.promise;
  } catch {
    if (drawn.get(section) === entry) drawn.delete(section);
    return;
  }
  entry.task = undefined;
  if (drawn.get(section) !== entry) return; // Dropped while drawing.
  if (target !== canvas) {
    section.replaceChild(target, canvas);
    entry.canvas = target;
  }
}

function drop(section: HTMLElement): void {
  const entry = drawn.get(section);
  if (!entry) return;
  drawn.delete(section);
  entry.task?.cancel();
  // Releases the pixels at once: Safari keeps them until collection otherwise.
  entry.canvas.width = entry.canvas.height = 0;
  entry.canvas.remove();
}

function update(doc: PDFDocumentProxy): void {
  const slides = reveal.getSlides();
  const current = slides.indexOf(reveal.getCurrentSlide());
  slides.forEach((section, index) => {
    if (Math.abs(index - current) <= KEEP) void draw(doc, section);
    else drop(section);
  });
}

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

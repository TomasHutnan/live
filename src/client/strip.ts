import type { Item } from "../shared/protocol.ts";
import "./deck-bridge.ts";
import type { PreviewReply, PreviewRequest } from "./preview.ts";
import { onNavigation, type RevealApi } from "./reveal.ts";

/** Far past any real step count: reveal then shows every fragment of the slide. */
const ALL_STEPS = 1000;

interface Tile {
  h: number;
  v: number;
  section: HTMLElement;
  node: HTMLButtonElement;
  thumb: HTMLElement;
  drawn: boolean;
}

/** Media that would load or play in a copy. */
const LIVE_MEDIA = "iframe, video, audio, object, embed, script";
/** Reveal's passing states, which a copy must not keep. */
const PASSING_STATES = new Set(["overview", "paused", "focused", "no-transition", "overview-deactivating"]);
/** A deck made from a PDF, whose thumbnails come from its renderer. */
const isPdfDeck = () => document.getElementById("live-pdf-data") !== null;
const RENDERER_WAIT_MS = 400;
/** Time since the page opened after which a missing renderer counts as failed. */
const RENDERER_GIVE_UP_MS = 30_000;

/**
 * A copy of an HTML slide, scaled down into a box `width` pixels across, inside
 * its own reveal element so the deck's styles reach it. It shows every step.
 * Best effort: canvases come out empty and media is left out.
 */
function slideCopy(reveal: RevealApi, section: HTMLElement, width: number): HTMLElement {
  const config = reveal.getConfig();
  const computed = reveal.getComputedSlideSize();
  const w = typeof config.width === "number" ? config.width : computed.width;
  const h = typeof config.height === "number" ? config.height : computed.height;
  const scale = width / w;

  const copy = section.cloneNode(true) as HTMLElement;
  copy.hidden = false;
  copy.removeAttribute("aria-hidden");
  copy.style.display = "block";
  copy.classList.remove("past", "future", "stack");
  copy.classList.add("present");
  for (const nested of copy.querySelectorAll(":scope > section")) nested.remove();
  for (const step of copy.querySelectorAll(".fragment")) step.classList.add("visible");
  for (const node of copy.querySelectorAll(LIVE_MEDIA)) node.remove();
  // A copied radio button would share its group with the real one, and uncheck it.
  // Ids stay: the copies come later in the page, so lookups still find the real
  // elements, and MathJax's SVG refers to its own shapes by id.
  for (const node of copy.querySelectorAll("[name]")) node.removeAttribute("name");
  // Reveal loads these only near the current slide.
  for (const node of copy.querySelectorAll("[data-src]")) {
    if (!node.getAttribute("src")) node.setAttribute("src", node.getAttribute("data-src")!);
  }

  const slides = document.createElement("div");
  slides.className = "slides";
  slides.style.cssText =
    `position:absolute;inset:0 auto auto 0;margin:0;width:${w}px;height:${h}px;` +
    `transform:scale(${scale});transform-origin:0 0;`;
  slides.append(copy);
  const deck = document.createElement("div");
  const classes = [...reveal.getRevealElement().classList].filter((name) => !PASSING_STATES.has(name));
  deck.className = [...classes, "live-thumb-deck"].join(" ");
  deck.style.cssText = `position:relative;width:${width}px;height:${Math.round(h * scale)}px;`;
  deck.setAttribute("aria-hidden", "true");
  deck.inert = true;
  deck.append(slides);
  return deck;
}

/** The slide's own heading, which is how the presenter recognises it. */
function slideTitle(section: HTMLElement): string {
  const heading = section.querySelector("h1, h2, h3");
  if (!heading) return "";
  // Quarto puts the section number in its own span, flush against the words.
  const parts = [...heading.childNodes].map((node) => node.textContent ?? "");
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * The slide strip at the bottom of the controls. Folded, it is a faint handle.
 * Unfolded, it lists every slide by number and title, scrolled to the current
 * one, and flicks sideways like any list. Pointing at a tile shows that slide
 * in a preview above the strip; a tap jumps there.
 *
 * The preview is one more copy of the deck in a frame, made on first unfold,
 * because a copy of the deck is the only thing that draws every deck right.
 */
export class SlideStrip {
  private readonly root = document.createElement("div");
  private readonly handle = document.createElement("button");
  private readonly list = document.createElement("div");
  private readonly previewBox = document.createElement("div");
  private readonly previewLabel = document.createElement("div");
  private frame?: HTMLIFrameElement;
  private frameReady = false;
  private tiles: Tile[] = [];
  /** Draws thumbnails as their tiles scroll near, not all at once. */
  private readonly watcher = new IntersectionObserver((entries) => this.onVisible(entries), {
    root: this.list,
    rootMargin: "0px 400px",
  });
  private pointed?: Tile;
  /** Where a touch started, to tell a tap from a flick. */
  private press?: { id: number; x: number; y: number; tile: Tile };

  constructor(
    private readonly reveal: RevealApi,
    private readonly slug: string,
    private readonly items: () => Item[],
  ) {
    this.root.className = "live-strip";
    this.handle.type = "button";
    this.handle.className = "live-strip-handle";
    this.handle.title = "Slides";
    this.handle.setAttribute("aria-label", "Slides");
    this.handle.setAttribute("aria-expanded", "false");
    this.handle.addEventListener("click", () => {
      this.open = !this.open;
      this.handle.blur(); // Space and the arrows must keep driving reveal.
    });

    this.list.className = "live-strip-list";
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-label", "Slides");
    this.previewBox.className = "live-strip-preview";
    this.previewBox.hidden = true;
    this.previewLabel.className = "live-strip-preview-label";
    this.previewBox.append(this.previewLabel);

    this.root.append(this.previewBox, this.list, this.handle);
    document.body.append(this.root);

    this.list.addEventListener("pointerover", (event) => {
      if (event.pointerType === "mouse") this.point(this.tileAt(event.target));
    });
    this.list.addEventListener("pointerleave", () => this.point(undefined));
    this.list.addEventListener("pointerdown", (event) => {
      const tile = this.tileAt(event.target);
      if (!tile || event.button !== 0) return;
      this.press = { id: event.pointerId, x: event.clientX, y: event.clientY, tile };
      this.point(tile);
    });
    this.list.addEventListener("pointermove", (event) => {
      if (event.pointerType === "mouse" || this.press?.id !== event.pointerId) return;
      // A finger or pen sliding along the strip shows each slide it passes over.
      const under = document.elementFromPoint(event.clientX, event.clientY);
      this.point(this.tileAt(under) ?? this.pointed);
    });
    // On the window, so a pen or mouse let go outside the strip still ends the press.
    window.addEventListener("pointerup", (event) => {
      const press = this.press;
      if (!press || press.id !== event.pointerId) return;
      this.press = undefined;
      if (event.pointerType !== "mouse") this.point(undefined);
      const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
      if (moved < 12 && this.tileAt(event.target) === press.tile) this.jump(press.tile);
    });
    // Also when the browser takes a touch over to scroll the list.
    window.addEventListener("pointercancel", (event) => {
      if (this.press?.id !== event.pointerId) return;
      this.press = undefined;
      this.point(undefined);
    });
    // A pointer never focuses a tile, so Space keeps driving reveal. The touch
    // "mousedown" that browsers send after pointerup would focus it otherwise.
    this.list.addEventListener("mousedown", (event) => event.preventDefault());
    // Enter only: Space belongs to reveal, even on a tile reached with Tab.
    this.list.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        const tile = this.tileAt(event.target);
        if (tile) {
          event.preventDefault();
          this.jump(tile);
        }
      }
    });

    window.addEventListener("message", (event) => {
      if (!this.frame || event.origin !== location.origin || event.source !== this.frame.contentWindow) return;
      if ((event.data as PreviewReply)?.live === "preview-ready") {
        this.frameReady = true;
        this.showPreview();
      }
    });
    onNavigation(reveal, () => this.markCurrent());
  }

  get open(): boolean {
    return this.root.classList.contains("live-strip-open");
  }

  set open(value: boolean) {
    this.root.classList.toggle("live-strip-open", value);
    this.handle.setAttribute("aria-expanded", String(value));
    this.handle.title = value ? "Hide slides" : "Slides";
    if (!value) {
      this.point(undefined);
      return;
    }
    if (!this.tiles.length) this.build(); // The slides never change, so neither do the tiles.
    this.ensureFrame();
    this.markCurrent();
  }

  private build(): void {
    const slides = this.reveal.getSlides();
    this.tiles = slides.map((section, index) => {
      // Reveal leaves v out for a slide that isn't in a vertical stack.
      const { h, v = 0 } = this.reveal.getIndices(section);
      const node = document.createElement("button");
      node.type = "button";
      node.className = v > 0 ? "live-strip-tile live-strip-vertical" : "live-strip-tile";
      node.setAttribute("role", "option");
      node.dataset.index = String(index);
      const thumb = document.createElement("span");
      thumb.className = "live-strip-thumb";
      const number = document.createElement("span");
      number.className = "live-strip-number";
      number.textContent = String(index + 1);
      thumb.append(number);
      const title = document.createElement("span");
      title.className = "live-strip-title";
      title.textContent = slideTitle(section);
      node.append(thumb, title);
      node.title = title.textContent ? `${index + 1}. ${title.textContent}` : `Slide ${index + 1}`;
      return { h, v, section, node, thumb, drawn: false };
    });
    const { width, height } = this.reveal.getComputedSlideSize();
    this.list.style.setProperty("--live-thumb-ratio", `${width} / ${height}`);
    // Tall enough for a 140 px wide thumbnail in the deck's shape, a title line if
    // any slide has one (a PDF has none), and the padding.
    const titled = this.tiles.some((tile) => tile.node.querySelector(".live-strip-title")!.textContent);
    this.root.style.setProperty("--live-strip", `${Math.ceil((140 * height) / width) + (titled ? 52 : 33)}px`);
    this.watcher.disconnect();
    this.list.replaceChildren(...this.tiles.map((tile) => tile.node));
    for (const tile of this.tiles) this.watcher.observe(tile.node);
  }

  private onVisible(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const tile = this.tileAt(entry.target);
      if (tile) void this.draw(tile);
    }
  }

  private async draw(tile: Tile): Promise<void> {
    if (tile.drawn) return;
    // A PDF deck's renderer loads after the deck itself. Until it's there, wait,
    // rather than copying the empty page.
    if (isPdfDeck() && !window.liveDeck) {
      // A renderer that never comes leaves the number and title, not a copy.
      if (performance.now() < RENDERER_GIVE_UP_MS) setTimeout(() => void this.draw(tile), RENDERER_WAIT_MS);
      return;
    }
    tile.drawn = true;
    this.watcher.unobserve(tile.node);
    const width = tile.thumb.clientWidth || 136;
    let picture: HTMLElement | undefined;
    try {
      picture = window.liveDeck
        ? await this.pageImage(tile.section, Math.ceil(width * Math.min(window.devicePixelRatio || 1, 2)))
        : slideCopy(this.reveal, tile.section, width);
    } catch {
      // Number and title still say which slide it is.
    }
    if (picture) tile.thumb.prepend(picture);
  }

  /**
   * A PDF page as a compressed image rather than a canvas: a canvas holds its
   * pixels for good, and Safari caps the total. The browser may drop a decoded
   * image's pixels and decode it again when needed.
   */
  private async pageImage(section: HTMLElement, width: number): Promise<HTMLElement | undefined> {
    const canvas = await window.liveDeck!.thumbnail(section, width);
    if (!canvas) return undefined;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    canvas.width = canvas.height = 0;
    if (!blob) return undefined;
    const image = document.createElement("img");
    image.alt = "";
    image.src = URL.createObjectURL(blob);
    return image;
  }

  private ensureFrame(): void {
    if (this.frame) return;
    const frame = document.createElement("iframe");
    frame.title = "Slide preview";
    frame.tabIndex = -1;
    frame.src = `/controls/${this.slug}/next`;
    this.previewBox.prepend(frame);
    this.frame = frame;
  }

  private tileAt(target: EventTarget | null): Tile | undefined {
    const node = (target as Element | null)?.closest?.(".live-strip-tile") as HTMLElement | null;
    if (!node || !this.list.contains(node)) return undefined;
    return this.tiles[Number(node.dataset.index)];
  }

  private point(tile: Tile | undefined): void {
    if (tile === this.pointed) return;
    this.pointed?.node.classList.remove("live-strip-pointed");
    this.pointed = tile;
    tile?.node.classList.add("live-strip-pointed");
    this.showPreview();
  }

  private showPreview(): void {
    const tile = this.pointed;
    this.previewBox.hidden = !tile;
    if (!tile) return;
    // Over the tile, but kept inside the strip.
    const strip = this.root.getBoundingClientRect();
    const rect = tile.node.getBoundingClientRect();
    const width = this.previewBox.offsetWidth;
    const left = Math.min(Math.max(rect.left + rect.width / 2 - width / 2, strip.left + 8), strip.right - width - 8);
    this.previewBox.style.left = `${left - strip.left}px`;
    this.previewLabel.textContent = tile.node.title;
    if (!this.frameReady) return;
    const request: PreviewRequest = {
      live: "preview",
      position: { h: tile.h, v: tile.v, f: ALL_STEPS },
      items: this.items(),
      advance: false,
    };
    this.frame?.contentWindow?.postMessage(request, location.origin);
  }

  private jump(tile: Tile): void {
    this.point(undefined);
    tile.node.blur(); // Space and the arrows must drive reveal, not press this tile again.
    this.reveal.slide(tile.h, tile.v);
  }

  private markCurrent(): void {
    if (!this.open) return;
    const { h, v } = this.reveal.getIndices();
    for (const tile of this.tiles) {
      const current = tile.h === h && tile.v === v;
      tile.node.classList.toggle("live-strip-current", current);
      tile.node.setAttribute("aria-selected", String(current));
      if (current) tile.node.scrollIntoView({ block: "nearest", inline: "center" });
    }
  }
}

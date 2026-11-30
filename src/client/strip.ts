import type { Item } from "../shared/protocol.ts";
import type { PreviewReply, PreviewRequest } from "./preview.ts";
import { onNavigation, type RevealApi } from "./reveal.ts";

/** Far past any real step count: reveal then shows every fragment of the slide. */
const ALL_STEPS = 1000;

interface Tile {
  h: number;
  v: number;
  node: HTMLButtonElement;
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
    this.build();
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
      const number = document.createElement("span");
      number.className = "live-strip-number";
      number.textContent = String(index + 1);
      const title = document.createElement("span");
      title.className = "live-strip-title";
      title.textContent = slideTitle(section);
      node.append(number, title);
      node.title = title.textContent ? `${index + 1}. ${title.textContent}` : `Slide ${index + 1}`;
      return { h, v, node };
    });
    this.list.replaceChildren(...this.tiles.map((tile) => tile.node));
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

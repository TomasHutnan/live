import type { JoinCard } from "../shared/protocol.ts";
import { onNavigation, type RevealApi } from "./reveal.ts";

/** How far the pointer goes before a press on the card becomes a drag. */
const DRAG_THRESHOLD_PX = 4;

/**
 * The join code. It sits over the deck, not in it, so slide indices, stored ink
 * and the export never see it. A card shows by itself on the first slide, and
 * the presenter can raise it full screen on any slide. It sits inside the reveal
 * element so that it fits the slide area on the controls page too.
 *
 * The presenter can drag the card off text it covers, or hide it. With `onEdit`
 * given (the controls page) the card is movable and has a hide button, and a
 * hidden card stays there faded, with a button to bring it back.
 */
export class JoinCode {
  private readonly root = document.createElement("div");
  private readonly card = document.createElement("div");
  private readonly toggle = document.createElement("button");
  private full = false;
  private state: JoinCard = { hidden: false, place: null };

  constructor(
    private readonly reveal: RevealApi,
    slug: string,
    caption: string,
    private readonly onEdit?: (card: JoinCard) => void,
  ) {
    this.root.className = "live-join";
    const image = document.createElement("img");
    image.src = `/${slug}/qr.svg`;
    image.alt = "";
    image.loading = "lazy"; // Hidden on phones, which then never fetch it.
    const heading = document.createElement("strong");
    heading.textContent = caption;
    const link = document.createElement("span");
    link.textContent = `${location.host}/${slug}`;
    const words = document.createElement("div");
    words.className = "live-join-words";
    words.append(heading, link);
    const card = this.card;
    card.className = "live-join-card";
    card.append(image, words);
    this.root.append(card);
    if (onEdit) this.makeEditable(image);
    reveal.getRevealElement().append(this.root);
    onNavigation(reveal, () => this.sync());
    this.sync();
  }

  get shown(): boolean {
    return this.full;
  }

  set shown(value: boolean) {
    this.full = value;
    this.sync();
  }

  /** Where the card is and whether it shows, as the presenter last left it. */
  set placement(card: JoinCard) {
    this.state = card;
    this.sync();
  }

  private sync(): void {
    const { h, v } = this.reveal.getIndices();
    const { hidden, place } = this.state;
    this.root.classList.toggle("live-join-full", this.full);
    this.root.classList.toggle("live-join-off", !this.full && hidden);
    this.root.hidden = !this.full && (h !== 0 || v !== 0 || (hidden && !this.onEdit));
    this.card.style.setProperty("--live-join-x", String(place?.x ?? 1));
    this.card.style.setProperty("--live-join-y", String(place?.y ?? 0.5));
    const label = hidden ? "Show join code on this slide" : "Hide join code on this slide";
    this.toggle.title = label;
    this.toggle.setAttribute("aria-label", label);
    this.toggle.setAttribute("aria-pressed", String(hidden));
  }

  private edit(card: JoinCard): void {
    this.placement = card;
    this.onEdit?.(card);
  }

  private makeEditable(image: HTMLImageElement): void {
    this.root.classList.add("live-join-editable");
    image.draggable = false;
    this.toggle.type = "button";
    this.toggle.className = "live-join-toggle";
    this.toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      this.edit({ ...this.state, hidden: !this.state.hidden });
      this.toggle.blur(); // Keys go back to the deck.
    });
    this.card.append(this.toggle);

    let drag: { id: number; x: number; y: number; from: { x: number; y: number }; moved: boolean } | null = null;
    this.card.addEventListener("pointerdown", (e) => {
      if (this.full || this.state.hidden || drag || e.button !== 0 || e.target === this.toggle) return;
      e.preventDefault();
      this.card.setPointerCapture(e.pointerId);
      const style = this.card.style;
      const from = {
        x: Number(style.getPropertyValue("--live-join-x")),
        y: Number(style.getPropertyValue("--live-join-y")),
      };
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from, moved: false };
    });
    this.card.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      this.root.classList.add("live-join-dragging");
      // The card moves inside a margin of 3% on each side, as in live.css.
      const room = this.root.getBoundingClientRect();
      const card = this.card.getBoundingClientRect();
      const free = (size: number, own: number) => Math.max(1, size * 0.94 - own);
      const clamp = (n: number) => Math.min(1, Math.max(0, n));
      this.state = {
        ...this.state,
        place: {
          x: clamp(drag.from.x + dx / free(room.width, card.width)),
          y: clamp(drag.from.y + dy / free(room.height, card.height)),
        },
      };
      this.sync();
    });
    const end = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      this.root.classList.remove("live-join-dragging");
      if (moved) this.edit(this.state);
    };
    this.card.addEventListener("pointerup", end);
    this.card.addEventListener("pointercancel", end);
  }
}

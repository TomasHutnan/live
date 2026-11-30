// What a deck's own code offers the live client. Only PDF decks offer anything
// so far: pdf.js is in their renderer, and the strip can't draw a PDF page alone.

export interface DeckBridge {
  /** Draws the slide small, `width` device pixels across. */
  thumbnail(section: HTMLElement, width: number): Promise<HTMLCanvasElement | undefined>;
}

declare global {
  interface Window {
    liveDeck?: DeckBridge;
  }
}

export {};

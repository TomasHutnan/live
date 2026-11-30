import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLIENT_TAG, deckTitle, hasRevealInitialize, insertBeforeBodyEnd, relativeReferences } from "./inject.ts";
import { inspectPdf, isPdf, type PdfAssets, pdfAssets, pdfDeckHtml } from "./pdf.ts";
import type { Deck, Store } from "./store.ts";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export class UploadError extends Error {}

export interface UploadResult {
  deck: Deck;
  /** True when these exact bytes were uploaded before. */
  existing: boolean;
  warnings: string[];
}

/** Decks are immutable: identical bytes reuse the deck, changed bytes make a new one. */
export class DeckFiles {
  constructor(
    private readonly dir: string,
    private readonly store: Store,
    private readonly pdf: () => PdfAssets = pdfAssets,
  ) {
    mkdirSync(dir, { recursive: true });
  }

  originalPath(deck: Deck): string {
    return join(this.dir, `${deck.id}.original.html`);
  }

  servedPath(deck: Deck): string {
    return join(this.dir, `${deck.id}.live.html`);
  }

  private writeAtomic(path: string, content: Buffer | string): void {
    const temp = `${path}.tmp`;
    writeFileSync(temp, content);
    renameSync(temp, path);
  }

  async ingest(bytes: Buffer, filename: string): Promise<UploadResult> {
    // Identical bytes are the same deck, a PDF included: its wrapper is made once.
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (isPdf(bytes)) {
      const known = this.store.deckByHash(hash);
      if (known) return { deck: known, existing: true, warnings: [] };
      return this.ingestPdf(bytes, filename, hash);
    }

    const html = bytes.toString("utf8");
    if (!hasRevealInitialize(html)) {
      throw new UploadError(
        "This file is neither a PDF nor a reveal.js deck (it has no Reveal.initialize call). " +
          "Upload a PDF or the HTML that Quarto built.",
      );
    }
    const relative = relativeReferences(html);
    const warnings = relative.length
      ? [
          `The deck references ${relative.length} relative file(s) that will not be served: ${relative.slice(0, 5).join(", ")}. ` +
            "Build it with embed-resources: true.",
        ]
      : [];

    const known = this.store.deckByHash(hash);
    if (known) return { deck: known, existing: true, warnings };
    const deck = this.save(html, bytes, deckTitle(html) ?? filename.replace(/\.html?$/i, ""), filename, hash);
    return { deck, existing: false, warnings };
  }

  /** One page, one slide. The PDF is wrapped in a reveal.js deck and stored as that. */
  private async ingestPdf(bytes: Buffer, filename: string, hash: string): Promise<UploadResult> {
    let info;
    try {
      info = await inspectPdf(bytes);
    } catch (error) {
      throw new UploadError(`This PDF could not be read: ${(error as Error).message}`);
    }
    if (info.pages === 0) throw new UploadError("This PDF has no pages.");
    // The same PDF may have arrived again while this one was being read.
    const known = this.store.deckByHash(hash);
    if (known) return { deck: known, existing: true, warnings: [] };
    const title = info.title ?? filename.replace(/\.pdf$/i, "");
    const html = pdfDeckHtml(bytes, info, title, this.pdf());
    const deck = this.save(html, Buffer.from(html), title, filename, hash);
    return { deck, existing: false, warnings: [] };
  }

  private save(html: string, original: Buffer, title: string, filename: string, hash: string): Deck {
    const deck: Deck = { id: randomUUID(), title, filename, hash, size: original.length, uploadedAt: Date.now() };
    this.writeAtomic(this.originalPath(deck), original);
    this.writeAtomic(this.servedPath(deck), insertBeforeBodyEnd(html, CLIENT_TAG));
    this.store.insertDeck(deck);
    return deck;
  }

  remove(deck: Deck): void {
    this.store.deleteDeck(deck.id);
    rmSync(this.originalPath(deck), { force: true });
    rmSync(this.servedPath(deck), { force: true });
  }
}

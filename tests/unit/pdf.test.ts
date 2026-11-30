import { describe, expect, it } from "vitest";
import { hasRevealInitialize } from "../../src/server/inject.ts";
import { inspectPdf, isPdf, pdfDeckHtml } from "../../src/server/pdf.ts";
import { makePdf } from "../support/pdf.ts";

const hostile = "var s = '</script><script>alert(1)</script><!--';";
const assets = { reveal: hostile, revealCss: ".reveal{}", runtime: hostile, worker: hostile };

describe("PDF decks", () => {
  it("reads pages, size and title", async () => {
    const info = await inspectPdf(makePdf([[1, 0, 0], [0, 1, 0]], [800, 600], "Week 9"));
    expect(info).toEqual({ pages: 2, width: 800, height: 600, title: "Week 9" });
    expect(isPdf(makePdf([[0, 0, 0]]))).toBe(true);
    expect(isPdf(Buffer.from("<!doctype html>"))).toBe(false);
  });

  it("wraps a PDF in a deck with one section per page that no embedded script can break out of", () => {
    const html = pdfDeckHtml(Buffer.from("%PDF-1.4"), { pages: 3, width: 800, height: 600 }, "A <b>title</b>", assets);
    expect(hasRevealInitialize(html)).toBe(true);
    expect(html.match(/<section class="live-pdf-page"/g)).toHaveLength(3);
    expect(html).toContain("<title>A &lt;b&gt;title&lt;/b&gt;</title>");
    expect(html).toContain('"height":960');
    // Only the page's own script elements close: none of the embedded code does.
    expect(html.match(/<\/script>/g)).toHaveLength(5);
    expect(html).not.toContain("<!--");
  });
});

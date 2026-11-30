import { makePdf } from "../support/pdf.ts";
import { connected, draw, expect, inkIds, nextSlug, type Page, position, presenterContext, test, tool } from "./harness.ts";

const COLOURS: [number, number, number][] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** The colour in the middle of the current page's canvas, once it has been drawn. */
const pageColour = (page: Page) =>
  page.evaluate(() => {
    const canvas = window.Reveal.getCurrentSlide().querySelector("canvas");
    if (!canvas || canvas.width === 0) return null;
    const [r, g, b] = canvas.getContext("2d")!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
    return [Math.round(r! / 255), Math.round(g! / 255), Math.round(b! / 255)];
  });

test("a PDF becomes a deck with one slide per page, followed and drawn on like any deck", async ({ browser, server }) => {
  const deck = await server.upload(makePdf(COLOURS, [800, 600], "Week 9"), "week9.pdf");
  const slug = nextSlug();
  await server.createSession(slug, deck.id);

  const state = (await (await server.request("GET", "/api/state")).json()) as { decks: { id: string; title: string }[] };
  expect(state.decks.find((d) => d.id === deck.id)?.title).toBe("Week 9");

  const presenter = await presenterContext(browser);
  const controls = await presenter.newPage();
  await controls.goto(`${server.url}/controls/${slug}`);
  await connected(controls);
  const viewer = await (await browser.newContext()).newPage();
  await viewer.goto(`${server.url}/${slug}`);
  await connected(viewer);

  expect(await viewer.evaluate(() => window.Reveal.getTotalSlides())).toBe(3);
  // The slide keeps the page's shape.
  expect(await viewer.evaluate(() => window.Reveal.getConfig().height)).toBe(960);
  await expect.poll(() => pageColour(viewer)).toEqual([1, 0, 0]);

  await controls.keyboard.press("ArrowRight");
  await controls.keyboard.press("ArrowRight");
  await expect.poll(() => position(viewer)).toEqual({ h: 2, v: 0, f: -1 });
  await expect.poll(() => pageColour(viewer)).toEqual([0, 0, 1]);

  await tool(controls, "Pen");
  await draw(controls, [200, 200], [600, 500]);
  await expect.poll(() => inkIds(viewer).then((ids) => ids.length)).toBe(1);

  // The export carries the PDF and draws it offline.
  const exported = await (await server.request("GET", `/controls/${slug}/export`)).text();
  expect(exported).toContain('id="live-pdf-data"');
  expect(exported).toContain('id="live-data"');
  const offline = await (await browser.newContext({ offline: true })).newPage();
  await offline.setContent(exported, { waitUntil: "load" });
  await offline.evaluate(() => window.Reveal.slide(2, 0));
  await expect.poll(() => pageColour(offline)).toEqual([0, 0, 1]);
  await expect.poll(() => inkIds(offline).then((ids) => ids.length)).toBe(1);
  await presenter.close();
});

test("a PDF that isn't one is refused, and the same PDF twice is one deck", async ({ server }) => {
  const form = new FormData();
  form.append("file", new Blob([Buffer.from("%PDF-1.4 not really")]), "broken.pdf");
  const refused = await server.request("POST", "/api/decks", form);
  expect(refused.status).toBe(422);
  expect(((await refused.json()) as { error: string }).error).toMatch(/PDF could not be read/);

  const bytes = makePdf(COLOURS.slice(0, 1));
  const first = await server.upload(bytes, "one.pdf");
  const second = await server.upload(bytes, "again.pdf");
  expect(second.id).toBe(first.id);
});

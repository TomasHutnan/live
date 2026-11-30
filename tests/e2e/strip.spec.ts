import { connected as ready, expect, PASSWORD, position, presenterContext, test, USER } from "./harness.ts";

test("the slide strip lists every slide, previews one under the pointer, and jumps on a tap", async ({
  browser,
  server,
  deckSlug,
}) => {
  const presenterCtx = await presenterContext(browser);
  const controls = await presenterCtx.newPage();
  await controls.goto(`${server.url}/controls/${deckSlug}`);
  await ready(controls);
  const viewer = await (await browser.newContext()).newPage();
  await viewer.goto(`${server.url}/${deckSlug}`);
  await ready(viewer);

  const list = controls.locator(".live-strip-list");
  await expect(list).toBeHidden();
  await controls.getByRole("button", { name: "Slides", exact: true }).click();
  await expect(list).toBeVisible();
  const total = await controls.evaluate(() => window.Reveal.getTotalSlides());
  await expect(list.locator(".live-strip-tile")).toHaveCount(total);
  await expect(list.locator(".live-strip-current")).toHaveAttribute("data-index", "0");

  const target = list.locator('.live-strip-tile[data-index="12"]');
  await target.scrollIntoViewIfNeeded();
  await target.hover();
  const preview = controls.locator(".live-strip-preview");
  await expect(preview).toBeVisible();
  const frame = controls.frameLocator(".live-strip-preview iframe");
  const expected = await controls.evaluate(() => {
    const slide = window.Reveal.getSlides()[12]!;
    const { h, v } = (window.Reveal as unknown as { getIndices(s: HTMLElement): { h: number; v: number } }).getIndices(slide);
    return { h, v };
  });
  await expect
    .poll(() => frame.locator("html").evaluate(() => window.Reveal.getIndices()).then(({ h, v }) => ({ h, v })))
    .toEqual(expected);

  await target.click();
  await expect.poll(() => position(controls).then(({ h, v }) => ({ h, v }))).toEqual(expected);
  await expect.poll(() => position(viewer).then(({ h, v }) => ({ h, v }))).toEqual(expected);
  await expect(list.locator(".live-strip-current")).toHaveAttribute("data-index", "12");
  // Space then moves the deck on, rather than pressing the tile again.
  const jumped = await position(controls);
  await controls.keyboard.press("Space");
  await expect.poll(() => position(controls)).not.toEqual(jumped);
  expect((await position(controls)).h).toBeGreaterThanOrEqual(expected.h);
  await presenterCtx.close();
});

test("after a tap on a tile, Space still moves the deck on", async ({ browser, server, deckSlug }) => {
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 1180, height: 820 },
    httpCredentials: { username: USER, password: PASSWORD },
  });
  const controls = await context.newPage();
  await controls.goto(`${server.url}/controls/${deckSlug}`);
  await ready(controls);
  await controls.getByRole("button", { name: "Slides", exact: true }).tap();
  await controls.locator('.live-strip-tile[data-index="3"]').tap();
  await expect.poll(() => controls.evaluate(() => window.Reveal.getSlides().indexOf(window.Reveal.getCurrentSlide()))).toBe(3);
  expect(await controls.evaluate(() => document.activeElement?.closest(".live-strip-tile") ?? null)).toBeNull();
  const jumped = await position(controls);
  await controls.keyboard.press("Space");
  await expect.poll(() => position(controls)).not.toEqual(jumped);
  await context.close();
});

test("tiles show a small copy of their slide, drawn as they come near", async ({ browser, server, deckSlug }) => {
  const controls = await (await presenterContext(browser)).newPage();
  await controls.goto(`${server.url}/controls/${deckSlug}`);
  await ready(controls);
  await controls.getByRole("button", { name: "Slides", exact: true }).click();
  const tile = (i: number) => controls.locator(`.live-strip-tile[data-index="${i}"]`);
  await expect(tile(1).locator(".live-thumb-deck section")).toHaveCount(1);
  // The copy is that slide, with its steps shown, and nothing in it is live.
  const heading = await controls.evaluate(() => window.Reveal.getSlides()[1]!.querySelector("h2")!.textContent);
  await expect(tile(1).locator(".live-thumb-deck h2")).toHaveText(heading!);
  expect(await tile(1).locator(".live-thumb-deck .fragment:not(.visible), .live-thumb-deck iframe").count()).toBe(0);
  // Far tiles wait until they scroll near.
  const last = (await controls.evaluate(() => window.Reveal.getTotalSlides())) - 1;
  await expect(tile(last).locator(".live-thumb-deck")).toHaveCount(0);
  await tile(last).scrollIntoViewIfNeeded();
  await expect(tile(last).locator(".live-thumb-deck section")).toHaveCount(1);
  // The deck itself still has its own size and place.
  const box = await controls.locator(".reveal").first().boundingBox();
  expect(box!.y).toBeGreaterThan(40);
});

import { readFileSync } from "node:fs";
import { connected as ready, expect, fixturePath, nextSlug, type Page, position, presenterContext, test } from "./harness.ts";

test("viewer follows slides and steps, late joiner matches, viewer keys do nothing", async ({ browser, server, deckSlug }) => {
  const presenterCtx = await presenterContext(browser);
  const controls = await presenterCtx.newPage();
  await controls.goto(`${server.url}/controls/${deckSlug}`);
  await ready(controls);

  const viewerCtx = await browser.newContext();
  const viewer = await viewerCtx.newPage();
  await viewer.goto(`${server.url}/${deckSlug}`);
  await ready(viewer);

  // Walk far enough to cross fragments and vertical slides.
  for (let i = 0; i < 25; i++) {
    await controls.keyboard.press("ArrowRight");
    const expected = await position(controls);
    await expect.poll(() => position(viewer)).toEqual(expected);
  }
  for (let i = 0; i < 5; i++) {
    await controls.keyboard.press("ArrowLeft");
    const expected = await position(controls);
    await expect.poll(() => position(viewer)).toEqual(expected);
  }

  const held = await position(viewer);
  await viewer.keyboard.press("ArrowRight");
  await viewer.keyboard.press("Space");
  await viewer.waitForTimeout(100);
  expect(await position(viewer)).toEqual(held);

  const late = await (await browser.newContext()).newPage();
  await late.goto(`${server.url}/${deckSlug}`);
  await ready(late);
  await expect.poll(() => position(late)).toEqual(held);

  await presenterCtx.close();
  await viewerCtx.close();
});

test("browsing freely, then back to live", async ({ browser, server, deckSlug }) => {
  const presenterCtx = await presenterContext(browser);
  const controls = await presenterCtx.newPage();
  await controls.goto(`${server.url}/controls/${deckSlug}`);
  await ready(controls);
  const viewer = await (await browser.newContext()).newPage();
  await viewer.goto(`${server.url}/${deckSlug}`);
  await ready(viewer);

  await viewer.locator(".live-browse").click();
  await viewer.keyboard.press("ArrowRight");
  await viewer.keyboard.press("ArrowRight");
  await expect.poll(async () => (await position(viewer)).h).toBeGreaterThan(0);

  for (let i = 0; i < 4; i++) await controls.keyboard.press("ArrowRight");
  const live = await position(controls);
  await viewer.waitForTimeout(200);
  expect(await position(viewer)).not.toEqual(live);

  await viewer.locator(".live-browse").click();
  await expect.poll(() => position(viewer)).toEqual(live);
  await presenterCtx.close();
});

test("a viewer shows a disconnected state and recovers with the current position", async ({ browser, ownServer }) => {
  const server = await ownServer();
  const deck = await server.upload();
  await server.createSession("cv05-a", deck.id);

  const viewer = await (await browser.newContext()).newPage();
  await viewer.goto(`${server.url}/cv05-a`);
  await ready(viewer);
  await expect(viewer.locator(".live-banner")).toBeHidden();

  await server.stop();
  await expect(viewer.locator(".live-banner")).toBeVisible();
  await server.start();
  await ready(viewer);
  await expect(viewer.locator(".live-banner")).toBeHidden();
  await viewer.close();
});

test("removing a session tells viewers, and its code then waits for another", async ({ browser, server, deckSlug }) => {
  const viewer = await (await browser.newContext()).newPage();
  await viewer.goto(`${server.url}/${deckSlug}`);
  await ready(viewer);
  await server.removeSession(deckSlug);
  await expect(viewer.locator(".live-over")).toBeVisible();
  await expect(viewer.locator(".live-over")).toContainText("Prezentácia sa skončila");
  const waiting = await fetch(`${server.url}/${deckSlug}`);
  expect(waiting.status).toBe(200);
  expect(await waiting.text()).toContain('http-equiv="refresh"');
  expect((await fetch(`${server.url}/${nextSlug()}`)).status).toBe(404);
});

test("switching the code's session moves everyone to the new deck, and deactivating leaves them waiting", async ({
  browser,
  server,
  deckId,
}) => {
  const code = nextSlug();
  const first = await server.createSession(code, deckId, { title: "Week 1" });
  const presenterCtx = await presenterContext(browser);
  const controls = await presenterCtx.newPage();
  await controls.goto(`${server.url}/controls/${code}`);
  await ready(controls);
  const viewer = await (await browser.newContext()).newPage();
  await viewer.goto(`${server.url}/${code}`);
  await ready(viewer);
  await controls.keyboard.press("ArrowRight");
  await expect.poll(() => position(viewer)).not.toEqual({ h: 0, v: 0, f: -1 });
  const mark = (page: Page) => page.evaluate(() => ((window as unknown as { marked: boolean }).marked = true));
  const marked = (page: Page) => page.evaluate(() => (window as unknown as { marked?: boolean }).marked === true);
  await mark(viewer);
  await mark(controls);

  const week2 = await server.upload(`${readFileSync(fixturePath, "utf8")}<!-- ${code} week 2 -->`);
  const second = await server.createSession(code, week2.id, { title: "Week 2" });
  // Both pages load the new deck, at its own start.
  await expect.poll(() => marked(viewer)).toBe(false);
  await expect.poll(() => marked(controls)).toBe(false);
  await ready(viewer);
  await ready(controls);
  expect(await position(viewer)).toEqual({ h: 0, v: 0, f: -1 });

  await mark(viewer);
  expect((await server.json("PATCH", `/api/sessions/${second}`, { active: false })).status).toBe(204);
  await expect(viewer.locator(".live-over")).toContainText("práve neprebieha");
  await expect(controls.locator("[data-live-role=connection]")).toHaveText("Session not active");

  // Week 1 comes back where it was left.
  expect((await server.json("PATCH", `/api/sessions/${first}`, { active: true })).status).toBe(204);
  await expect.poll(() => marked(viewer), { timeout: 25_000 }).toBe(false);
  await ready(viewer);
  await expect.poll(() => position(viewer)).not.toEqual({ h: 0, v: 0, f: -1 });
  await expect(viewer.locator(".live-over")).toBeHidden();
  await presenterCtx.close();
});

test("the upgrade checks Origin", async ({ server, deckSlug }) => {
  const { WebSocket } = await import("ws");
  const attempt = (origin?: string) =>
    new Promise<string>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${deckSlug}`, { origin });
      socket.on("open", () => {
        resolve("open");
        socket.close();
      });
      socket.on("unexpected-response", (_req, res) => resolve(String(res.statusCode)));
      socket.on("error", () => resolve("error"));
    });
  expect(await attempt(server.url)).toBe("open");
  expect(await attempt("https://evil.example")).toBe("403");
  expect(await attempt(undefined)).toBe("403");
});

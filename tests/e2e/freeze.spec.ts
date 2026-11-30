import { connected as ready, expect, position, presenterContext, test } from "./harness.ts";

test("freezing keeps the audience on its slide while the presenter looks around, and unfreezing returns", async ({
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

  for (let i = 0; i < 3; i++) await controls.keyboard.press("ArrowRight");
  const held = await position(controls);
  await expect.poll(() => position(viewer)).toEqual(held);

  const freeze = controls.getByRole("button", { name: "Freeze audience", exact: true });
  await freeze.click();
  await expect(controls.locator("html")).toHaveClass(/live-frozen/);
  await expect(controls.locator(".live-frozen-label")).toBeVisible();
  for (let i = 0; i < 6; i++) await controls.keyboard.press("ArrowRight");
  await controls.keyboard.press("ArrowLeft");
  expect(await position(controls)).not.toEqual(held);
  await viewer.waitForTimeout(300);
  expect(await position(viewer)).toEqual(held);

  // A viewer joining now still lands where the audience is.
  const late = await (await browser.newContext()).newPage();
  await late.goto(`${server.url}/${deckSlug}`);
  await ready(late);
  await expect.poll(() => position(late)).toEqual(held);

  await freeze.click();
  await expect(controls.locator("html")).not.toHaveClass(/live-frozen/);
  await expect(controls.locator(".live-frozen-label")).toBeHidden();
  await expect.poll(() => position(controls)).toEqual(held);

  await controls.keyboard.press("ArrowRight");
  const moved = await position(controls);
  await expect.poll(() => position(viewer)).toEqual(moved);
  await presenterCtx.close();
});

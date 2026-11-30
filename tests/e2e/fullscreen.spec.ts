import { connected as ready, expect, position, presenterContext, test } from "./harness.ts";

test("the controls' full-screen button fills the screen and keeps the toolbar", async ({ browser, server, deckSlug }) => {
  const context = await presenterContext(browser);
  const controls = await context.newPage();
  await controls.goto(`${server.url}/controls/${deckSlug}`);
  await ready(controls);
  const button = controls.getByRole("button", { name: "Full screen", exact: true });
  await button.click();
  await expect.poll(() => controls.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
  await expect(controls.locator(".live-bar")).toBeVisible();
  const leave = controls.getByRole("button", { name: "Leave full screen", exact: true });
  await expect(leave).toHaveAttribute("aria-pressed", "true");
  await leave.click();
  await expect.poll(() => controls.evaluate(() => document.fullscreenElement)).toBeNull();
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await context.close();
});

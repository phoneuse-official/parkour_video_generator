import { expect, test } from "@playwright/test";

test("primary navigation uses workflow language", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/command-center/);
  await expect(page.getByRole("heading", { name: "Command Center" })).toBeVisible();

  const nav = page.locator("nav");
  await expect(nav.getByRole("link", { name: /^Command\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Create\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Ideas\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Production\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Library\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Settings\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Discover\b/i })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: /^Remix\b/i })).toHaveCount(0);
});

test("mobile navigation does not reserve sidebar width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/create");
  await expect(page.getByRole("navigation").getByRole("link", { name: /^Command\b/i })).toBeVisible();
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);
});

import { expect, test } from "@playwright/test";

test("primary navigation uses workflow language", async ({ page }) => {
  await page.goto("/create");
  const nav = page.locator("nav");
  await expect(nav.getByRole("link", { name: /^Create\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Ideas\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Library\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Settings\b/i })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Discover\b/i })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: /^Command Center\b/i })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: /^Production\b/i })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: /^Remix\b/i })).toHaveCount(0);
});

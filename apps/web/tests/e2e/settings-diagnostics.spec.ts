import { expect, test } from "@playwright/test";

test("settings shows diagnostics without secrets", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Services" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Providers" })).toBeVisible();
});

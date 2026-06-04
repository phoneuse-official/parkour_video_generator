import { expect, test } from "@playwright/test";

test("studio exposes social URL to variant workflow", async ({ page }) => {
  await page.goto("/studio");

  await expect(page.getByLabel("Optional source URL")).toBeVisible();
  await expect(page.getByRole("button", { name: "Make variants from URL" })).toBeVisible();
});

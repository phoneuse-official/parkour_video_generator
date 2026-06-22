import { expect, test } from "@playwright/test";

test("studio exposes social URL to variant workflow", async ({ page }) => {
  await page.goto("/studio");

  await expect(page.getByLabel("Quick source URL import")).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate scripts from URL" })).toBeVisible();
});

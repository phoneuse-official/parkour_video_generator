import { expect, test } from "@playwright/test";

test("ideas performance page loads stats workflow", async ({ page }) => {
  await page.route("**/api/discovery/performance", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ entries: [] }),
    });
  });

  await page.goto("/discovery/performance");

  await expect(page.getByRole("heading", { name: "Ideas Performance" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save stats" })).toBeVisible();
});

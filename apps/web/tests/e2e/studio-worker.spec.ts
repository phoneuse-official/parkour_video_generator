import { expect, test } from "@playwright/test";

test("studio exposes only the script-based generator workflow", async ({ page }) => {
  await page.goto("/studio");

  await expect(page.getByRole("heading", { name: "Make variants" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Make variants", exact: true })).toBeVisible();
  await expect(page.getByText(/ProjectX/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /ProjectX studio/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Plan in ProjectX/i })).toHaveCount(0);
});

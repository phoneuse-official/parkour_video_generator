import { expect, test } from "@playwright/test";

test("studio exposes ProjectX mode", async ({ page }) => {
  await page.goto("/studio");

  await expect(page.getByRole("button", { name: "ProjectX studio" })).toBeVisible();
  await page.getByRole("button", { name: "ProjectX studio" }).click();
  await expect(page.getByRole("button", { name: "Plan in ProjectX" })).toBeVisible();
});

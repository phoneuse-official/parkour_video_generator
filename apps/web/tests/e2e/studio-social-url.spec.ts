import { expect, test } from "@playwright/test";

test("studio exposes social URL to variant workflow", async ({ page }) => {
  await page.goto("/studio");

  await expect(
    page.getByLabel("LinkedIn, Reddit, X, or GitHub URL"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate from URL" })).toBeVisible();
});

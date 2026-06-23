import { expect, test } from "@playwright/test";

test("studio exposes social URL to variant workflow", async ({ page }) => {
  await page.goto("/studio");

  await expect(page.getByLabel("Quick source URL import")).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate scripts from URL" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Generate scripts from URL" })).toHaveAttribute(
    "title",
    "Paste a source URL before importing.",
  );
  await page.getByLabel("Quick source URL import").fill("https://example.com/source-post");
  await expect(page.getByRole("button", { name: "Generate scripts from URL" })).toBeEnabled();
});

test("studio URL import shows a retry action after extraction fails", async ({ page }) => {
  await page.route("**/api/source/extract", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "source extractor unavailable" }),
    });
  });

  await page.goto("/studio");
  await page.getByLabel("Quick source URL import").fill("https://example.com/source-post");
  await page.getByRole("button", { name: "Generate scripts from URL" }).click();

  await expect(page.getByText("source extractor unavailable")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry URL import" })).toBeEnabled();
});

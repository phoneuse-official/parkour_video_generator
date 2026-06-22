import { expect, test } from "@playwright/test";

test("studio exposes only the script-based generator workflow", async ({ page }) => {
  await page.goto("/studio");

  await expect(page.getByRole("heading", { name: "Create Studio" })).toBeVisible();
  await expect(page.getByRole("button", { name: /脚本 & B-roll/i })).toBeVisible();
  await expect(page.getByText(/ProjectX/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /ProjectX studio/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Plan in ProjectX/i })).toHaveCount(0);
});

test("studio blocks B-roll candidates whose previews fail to load", async ({ page }) => {
  await page.route("**/api/studio/broll/plan", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        planSource: "rules",
        slots: [
          {
            id: "slot-1",
            lineNumber: 1,
            speaker: "stewie",
            scriptText: "Anthropic pays senior AI engineers 60 percent more.",
            intent: "Show concrete proof.",
            timingHint: "proof",
            preferredTypes: ["proof"],
            query: "Anthropic senior AI engineer salary proof",
            confirmed: false,
            candidates: [
              {
                id: "broken-proof",
                type: "proof",
                title: "Anthropic salary proof image",
                url: "/generated/broll/broken-preview.png",
                sourceUrl: "https://example.com/anthropic-salary",
                evidenceText: "Anthropic senior AI engineer salary proof.",
                relevanceScore: 96,
                freshnessScore: 80,
                aiGenerated: false,
                provider: "proof",
                mediaType: "image",
                status: "ready",
              },
            ],
          },
        ],
      }),
    });
  });
  await page.route("**/generated/broll/broken-preview.png", async (route) => {
    await route.fulfill({ status: 404, body: "missing" });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();

  await expect(page.getByText("preview failed").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Unavailable" })).toBeVisible();

  await page.getByRole("button", { name: /Auto attach best/i }).first().click();
  await expect(page.getByText("0/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByRole("button", { name: /Build quality previews/i })).toBeDisabled();
});

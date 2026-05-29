import { expect, test } from "@playwright/test";

test("create page consolidates creation into script and remix tabs", async ({ page }) => {
  await page.goto("/create");
  await expect(page.getByRole("tab", { name: /Script Video/i })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Remix Video/i })).toBeVisible();
  await expect(page.getByText("Start from")).toBeVisible();
  await expect(page.getByRole("radio", { name: /Topic/i })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Paste script/i })).toBeVisible();
  await expect(page.getByRole("radio", { name: /From URL/i })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Idea/i })).toBeVisible();
  await expect(page.getByText("Reference/product")).toHaveCount(0);
  await expect(page.getByText("Manual script")).toHaveCount(0);
  await page.getByRole("tab", { name: /Remix Video/i }).click();
  await expect(page.getByRole("button", { name: /Upload MP4/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /Fetch/i })).toBeVisible();
});

test("create can prefill from an idea", async ({ page }) => {
  await page.goto("/create?seed=idea&text=AI%20interview%20panic");
  await expect(page.getByRole("radio", { name: /Idea/i })).toBeChecked();
  await expect(page.getByRole("textbox", { name: /Idea/i })).toHaveValue("AI interview panic");
});

test("create can save a draft project", async ({ page }) => {
  await page.goto("/create");
  await page.getByRole("textbox", { name: /Topic/i }).fill(`test topic ${Date.now()}`);
  await Promise.all([
    page.waitForResponse((response) =>
      response.url().includes("/api/projects") &&
      response.request().method() === "POST" &&
      response.ok(),
    ),
    page.getByRole("button", { name: /Create draft/i }).click(),
  ]);
  await expect(page.getByText(/Draft saved/i)).toBeVisible({ timeout: 10000 });
});

test("generate variants carries the current seed into Studio", async ({ page }) => {
  const mockGenerateResponse = {
    fps: 30,
    companyId: "interviewcoder",
    companyAssetFolder: "interviewcoder",
    background: null,
    segments: [
      {
        id: "seg-000",
        lineNumber: 1,
        text: "AI interview panic",
        speaker: "peter",
        speakerSource: "manual",
        highlightPhrases: [],
        highlightSource: "none",
        audioUrl: "/generated/audio/test.mp3",
        durationSec: 1,
        broll: null,
        words: [
          { text: "AI", start: 0, end: 0.25 },
          { text: "interview", start: 0.25, end: 0.65 },
          { text: "panic", start: 0.65, end: 1 },
        ],
      },
    ],
    qualityReport: {
      brollSkipped: [],
      ttsNormalizations: [],
      captionWarnings: [],
    },
  };

  await page.route("**/api/generate", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `event: done\ndata: ${JSON.stringify(mockGenerateResponse)}\n\n`,
    });
  });

  await page.goto("/create?seed=idea&text=AI%20interview%20panic");
  await page.getByText("Generate variants").click();

  await expect(page).toHaveURL(/\/studio/);
  await expect(page.getByRole("textbox", { name: /BASE SCRIPT/i })).toHaveValue(/AI interview panic/);
  await expect(page.getByText("Best script - no B-roll")).toBeVisible();
});

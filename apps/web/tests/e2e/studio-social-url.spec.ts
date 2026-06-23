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

test("studio URL import can recover after retrying a failed extraction", async ({ page }) => {
  const recoveredScript = [
    "Stewie: This retry needs to land back in the editor.",
    "Peter: Wait, the failed URL import did not poison the whole workspace?",
    "Stewie: Correct. It recovered and the next click is B-roll planning.",
  ].join("\n");
  let extractAttempts = 0;

  await page.route("**/api/source/extract", async (route) => {
    extractAttempts += 1;
    if (extractAttempts === 1) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "source extractor unavailable" }),
      });
      return;
    }

    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        post: {
          id: "retry-post",
          platform: "linkedin",
          url: "https://example.com/source-post",
          author: "Retry Tester",
          title: "Retry recovered post",
          text: "A failed source import should recover cleanly on retry.",
          capturedAt: "2026-06-22T12:00:00.000Z",
        },
      }),
    });
  });

  await page.route("**/api/social/transform", async (route) => {
    const transformBody = (await route.request().postDataJSON()) as Record<string, unknown>;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        kind: "accepted",
        companyId: "interviewcoder",
        originalPost: transformBody.post,
        recommendedVariantId: "retry-recovered",
        variants: [
          {
            id: "retry-recovered",
            angle: "Recovery proof",
            title: "Retry recovery",
            hook: "A failed URL import recovered without a reset.",
            script: recoveredScript,
            caption: "Retry should be a real recovery path.",
            cta: "Comment RETRY.",
            visualBeats: ["Minecraft jump", "Status clears", "B-roll plan"],
            score: 91,
          },
        ],
      }),
    });
  });

  await page.goto("/studio");
  await page.getByLabel("Quick source URL import").fill("https://example.com/source-post");
  await page.getByRole("button", { name: "Generate scripts from URL" }).click();

  await expect(page.getByText("source extractor unavailable")).toBeVisible();
  await page.getByRole("button", { name: "Retry URL import" }).click();

  await expect(page.getByRole("textbox", { name: /BASE SCRIPT/i })).toHaveValue(recoveredScript);
  await expect(page.getByRole("button", { name: /Re-plan B-roll/i })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry URL import" })).toHaveCount(0);
  expect(extractAttempts).toBe(2);
});

test("studio URL import keeps extracted text editable when rewrite rejects it", async ({ page }) => {
  const sourceText = "A source post that is useful context but not ready for automatic rewrite.";

  await page.route("**/api/source/extract", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        post: {
          sourcePlatform: "linkedin",
          sourceUrl: "https://example.com/rejected-source",
          canonicalUrl: "https://example.com/rejected-source",
          authorName: "Rewrite Tester",
          authorHeadline: "Testing",
          companyName: null,
          postText: sourceText,
          postDate: null,
          reactionCount: null,
          commentCount: null,
          shareCount: null,
          media: [],
          raw: {},
        },
      }),
    });
  });

  await page.route("**/api/social/transform", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        kind: "rejected",
        companyId: "interviewcoder",
        originalPost: {},
        reason: "source-quality",
        sourceQuality: {
          grade: "REJECT",
          verificationLevel: "rejected",
          sourceType: "evergreen_advice",
          issues: ["Source lacks a concrete claim."],
          warnings: [],
          hardFacts: {
            numbers: [],
            namedEntities: [],
            timeAnchors: [],
            sourceUrls: [],
          },
        },
      }),
    });
  });

  await page.goto("/studio");
  await page.getByLabel("Quick source URL import").fill("https://example.com/rejected-source");
  await page.getByRole("button", { name: "Generate scripts from URL" }).click();

  await expect(page.getByRole("textbox", { name: /BASE SCRIPT/i })).toHaveValue(sourceText);
  await expect(page.getByText(/Source lacks a concrete claim/i)).toBeVisible();
  await expect(page.getByText(/original source text is loaded in the script editor/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /Re-plan \+ auto attach/i })).toBeVisible();
});

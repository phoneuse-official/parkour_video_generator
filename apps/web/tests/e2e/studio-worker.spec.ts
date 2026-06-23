import { expect, test } from "@playwright/test";

test("studio exposes only the script-based generator workflow", async ({ page }) => {
  await page.goto("/studio");

  await expect(page.getByRole("heading", { name: "Create Studio" })).toBeVisible();
  await expect(page.getByRole("button", { name: /脚本 & B-roll/i })).toBeVisible();
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await expect(page.getByRole("button", { name: /Auto attach best/i }).first()).toHaveAttribute(
    "title",
    "Plan B-roll slots before auto-attaching picks.",
  );
  await expect(page.getByRole("button", { name: /Build quality previews/i }).first()).toHaveAttribute(
    "title",
    "Plan B-roll slots before building the clean and directed previews.",
  );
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
  await expect(page.getByRole("button", { name: /Build quality previews/i }).first()).toBeDisabled();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).last()).toBeDisabled();
});

test("studio replaces a selected B-roll pick when a backup preview is available", async ({ page }) => {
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
            selectedCandidateId: "broken-primary",
            confirmed: true,
            candidates: [
              {
                id: "broken-primary",
                type: "proof",
                title: "Broken Anthropic proof",
                url: "/generated/broll/broken-primary.png",
                sourceUrl: "https://example.com/anthropic-salary-primary",
                evidenceText: "Anthropic senior AI engineer salary proof.",
                relevanceScore: 99,
                freshnessScore: 80,
                aiGenerated: false,
                provider: "proof",
                mediaType: "image",
                status: "ready",
              },
              {
                id: "backup-proof",
                type: "proof",
                title: "Backup Anthropic salary proof",
                url: "/generated/broll/backup-proof.png",
                sourceUrl: "https://example.com/anthropic-salary-backup",
                evidenceText: "Anthropic senior AI engineer salary proof backup.",
                relevanceScore: 94,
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
  await page.route("**/generated/broll/broken-primary.png", async (route) => {
    await route.fulfill({ status: 404, body: "missing" });
  });
  await page.route("**/generated/broll/backup-proof.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();

  await expect(page.getByText("1/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByText(/Recovered from a failed B-roll preview/i)).toBeVisible();
  await expect(page.getByText("Backup Anthropic salary proof").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).first()).toBeEnabled();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).last()).toBeEnabled();
});

test("studio marks selected B-roll failed when media preflight rejects it", async ({ page }) => {
  const mockGenerateResponse = {
    fps: 30,
    companyId: "interviewcoder",
    companyAssetFolder: "interviewcoder",
    background: null,
    segments: [
      {
        id: "seg-000",
        lineNumber: 1,
        text: "Anthropic pays senior AI engineers 60 percent more.",
        speaker: "stewie",
        speakerSource: "manual",
        highlightPhrases: [],
        highlightSource: "none",
        audioUrl: "/generated/audio/test.mp3",
        durationSec: 1,
        broll: null,
        words: [{ text: "Anthropic", start: 0, end: 1 }],
      },
    ],
    qualityReport: {
      brollSkipped: [],
      ttsNormalizations: [],
      captionWarnings: [],
    },
  };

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
            selectedCandidateId: "bad-preflight-proof",
            confirmed: true,
            candidates: [
              {
                id: "bad-preflight-proof",
                type: "proof",
                title: "Anthropic salary proof image",
                url: "/generated/broll/preflight-bad.png",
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
  await page.route("**/generated/broll/preflight-bad.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });
  await page.route("**/api/studio/broll/preflight", async (route) => {
    await route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        checked: 1,
        issues: [
          {
            lineNumber: 1,
            url: "/generated/broll/preflight-bad.png",
            title: "Anthropic salary proof image",
            severity: "error",
            message: "B-roll image file cannot be decoded by the local media decoder.",
          },
        ],
      }),
    });
  });
  await page.route("**/api/generate", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `event: done\ndata: ${JSON.stringify(mockGenerateResponse)}\n\n`,
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();
  await expect(page.getByText("1/1 B-roll confirmed")).toBeVisible();

  await page.getByRole("button", { name: /Build quality previews/i }).last().click();
  await expect(page.getByText(/B-roll image file cannot be decoded/i)).toBeVisible();

  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await expect(page.getByText("0/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByText("preview failed").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Unavailable" })).toBeVisible();
});

test("studio explains unseekable audio render failures with a recovery action", async ({ page }) => {
  const mockGenerateResponse = {
    fps: 30,
    companyId: "interviewcoder",
    companyAssetFolder: "interviewcoder",
    background: {
      path: "/backgrounds/default.mp4",
      label: "Default",
    },
    segments: [
      {
        id: "seg-000",
        lineNumber: 2,
        text: "The generated audio will fail render preflight.",
        speaker: "stewie",
        speakerSource: "manual",
        highlightPhrases: [],
        highlightSource: "none",
        audioUrl: "/generated/audio/bad-line-2.mp3",
        durationSec: 1,
        broll: null,
        words: [{ text: "audio", start: 0, end: 1 }],
      },
    ],
    qualityReport: {
      brollSkipped: [],
      ttsNormalizations: [],
      captionWarnings: [],
    },
  };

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
            scriptText: "This line has confirmed proof.",
            intent: "Show proof.",
            timingHint: "proof",
            preferredTypes: ["proof"],
            query: "confirmed proof",
            selectedCandidateId: "confirmed-proof",
            confirmed: true,
            candidates: [
              {
                id: "confirmed-proof",
                type: "proof",
                title: "Confirmed proof visual",
                url: "/generated/broll/confirmed-proof.png",
                sourceUrl: "https://example.com/confirmed-proof",
                evidenceText: "This line has confirmed proof.",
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
  await page.route("**/generated/broll/confirmed-proof.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });
  await page.route("**/api/studio/broll/preflight", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true, checked: 1, issues: [] }),
    });
  });
  await page.route("**/api/generate", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `event: done\ndata: ${JSON.stringify(mockGenerateResponse)}\n\n`,
    });
  });
  await page.route("**/api/render", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: [
        "event: progress",
        "data: {\"progress\":0.05,\"stage\":\"checking media\"}",
        "",
        "event: error",
        "data: {\"message\":\"Render media preflight failed: audio · line 2 · audio asset cannot be decoded or has no seekable duration.\"}",
        "",
        "",
      ].join("\n"),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();
  await page.getByRole("button", { name: /Build quality previews/i }).last().click();

  await expect(page.getByRole("button", { name: /^Create MP4$/ }).first()).toBeEnabled();
  await page.getByRole("button", { name: /^Create MP4$/ }).first().click();

  await expect(page.getByText(/voice audio on line 2 is not seekable/i)).toBeVisible();
  await expect(page.getByText(/Regenerate the preview to create fresh audio/i)).toBeVisible();
});

test("studio lets operators detach an attached B-roll pick", async ({ page }) => {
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
            selectedCandidateId: "attached-proof",
            confirmed: true,
            candidates: [
              {
                id: "attached-proof",
                type: "proof",
                title: "Anthropic salary proof image",
                url: "/generated/broll/attached-proof.png",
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
  await page.route("**/generated/broll/attached-proof.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();
  await expect(page.getByText("1/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).first()).toBeEnabled();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).last()).toBeEnabled();

  await page.getByRole("button", { name: "Detach" }).click();

  await expect(page.getByText("0/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).first()).toBeDisabled();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).last()).toBeDisabled();
  await expect(page.getByText(/Detached the B-roll pick/i)).toBeVisible();
});

test("studio confirms before resetting a workspace with B-roll picks", async ({ page }) => {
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
            selectedCandidateId: "attached-proof",
            confirmed: true,
            candidates: [
              {
                id: "attached-proof",
                type: "proof",
                title: "Anthropic salary proof image",
                url: "/generated/broll/attached-proof.png",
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
  await page.route("**/generated/broll/attached-proof.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();
  await expect(page.getByText("1/1 B-roll confirmed")).toBeVisible();

  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("Reset Studio to the sample script?");
    await dialog.dismiss();
  });
  await page.getByRole("button", { name: "Reset sample" }).click();

  await expect(page.getByText("1/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByText("Anthropic salary proof image").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).first()).toBeEnabled();
});

test("studio advances to the next missing B-roll slot after attach", async ({ page }) => {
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
            scriptText: "First line needs proof.",
            intent: "Show proof.",
            timingHint: "proof",
            preferredTypes: ["proof"],
            query: "first proof",
            confirmed: false,
            candidates: [
              {
                id: "first-proof",
                type: "proof",
                title: "First visual",
                url: "/generated/broll/first-proof.png",
                sourceUrl: "https://example.com/first",
                relevanceScore: 96,
                freshnessScore: 80,
                aiGenerated: false,
                provider: "proof",
                mediaType: "image",
                status: "ready",
              },
            ],
          },
          {
            id: "slot-2",
            lineNumber: 2,
            speaker: "peter",
            scriptText: "Second line needs a reaction.",
            intent: "Show reaction.",
            timingHint: "meme",
            preferredTypes: ["meme"],
            query: "second reaction",
            confirmed: false,
            candidates: [
              {
                id: "second-meme",
                type: "meme",
                title: "Second visual",
                url: "/generated/broll/second-meme.png",
                sourceUrl: "https://example.com/second",
                relevanceScore: 94,
                memeScore: 91,
                aiGenerated: false,
                provider: "meme",
                mediaType: "image",
                status: "ready",
              },
            ],
          },
        ],
      }),
    });
  });
  await page.route("**/generated/broll/first-proof.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });
  await page.route("**/generated/broll/second-meme.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });
  await page.route("**/api/generate", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `event: done\ndata: ${JSON.stringify({
        fps: 30,
        companyId: "interviewcoder",
        companyAssetFolder: "interviewcoder",
        background: null,
        segments: [
          {
            id: "seg-000",
            lineNumber: 1,
            text: "This preview was built from the B-roll workbench.",
            speaker: "stewie",
            speakerSource: "manual",
            highlightPhrases: [],
            highlightSource: "none",
            audioUrl: "/generated/audio/test.mp3",
            durationSec: 1,
            broll: null,
            words: [
              { text: "This", start: 0, end: 0.2 },
              { text: "preview", start: 0.2, end: 0.6 },
              { text: "works", start: 0.6, end: 1 },
            ],
          },
        ],
        qualityReport: {
          brollSkipped: [],
          ttsNormalizations: [],
          captionWarnings: [],
        },
      })}\n\n`,
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();
  await expect(page.getByText("0/2 B-roll confirmed")).toBeVisible();

  await page.getByRole("button", { name: "Attach", exact: true }).click();
  await expect(page.getByText("Attached line 1. Next: line 2 still needs B-roll.")).toBeVisible();
  await expect(page.getByText("1/2 B-roll confirmed")).toBeVisible();
  await expect(page.getByText("Second visual")).toBeVisible();

  await page.getByRole("button", { name: /Inspect/i }).click();
  await expect(page.getByRole("dialog", { name: "Second visual" })).toBeVisible();
  await expect(page.locator('[data-preview-size="inspect"]')).toBeVisible();
  await page.getByRole("button", { name: "Close B-roll inspector" }).click();
  await expect(page.getByRole("dialog", { name: "Second visual" })).toHaveCount(0);

  await page.getByRole("button", { name: "Attach", exact: true }).click();
  await expect(page.getByText("Attached line 2. All planned B-roll slots are ready.")).toBeVisible();
  await expect(page.getByText("2/2 B-roll confirmed")).toBeVisible();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).first()).toBeEnabled();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).last()).toBeEnabled();
  await page.getByRole("button", { name: /Build quality previews/i }).last().click();
  await expect(page.getByRole("heading", { name: "Video Variants" })).toBeVisible();
});

test("studio auto attach focuses the first slot that still needs B-roll", async ({ page }) => {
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
            scriptText: "First line has a good proof candidate.",
            intent: "Show proof.",
            timingHint: "proof",
            preferredTypes: ["proof"],
            query: "first proof",
            confirmed: false,
            candidates: [
              {
                id: "first-proof",
                type: "proof",
                title: "First proof visual",
                url: "/generated/broll/first-proof-auto.png",
                sourceUrl: "https://example.com/first",
                relevanceScore: 97,
                freshnessScore: 80,
                aiGenerated: false,
                provider: "proof",
                mediaType: "image",
                status: "ready",
              },
            ],
          },
          {
            id: "slot-2",
            lineNumber: 2,
            speaker: "peter",
            scriptText: "Second line still needs search.",
            intent: "Find a better reaction.",
            timingHint: "meme",
            preferredTypes: ["meme"],
            query: "second reaction",
            confirmed: false,
            candidates: [
              {
                id: "second-card",
                type: "proof",
                title: "Source card only",
                url: "card://source",
                sourceUrl: "https://example.com/second",
                relevanceScore: 100,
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
  await page.route("**/generated/broll/first-proof-auto.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();
  await page.getByRole("button", { name: /Auto attach best/i }).first().click();

  await expect(page.getByText("1/2 B-roll confirmed")).toBeVisible();
  await expect(page.locator('[data-preview-size="slotWide"]').first()).toBeVisible();
  await expect(page.getByText(/1 line still need a searchable candidate/i)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Attached B-roll" })).toBeVisible();
  await expect(page.getByText(/Auto \d+ · line match/i).first()).toBeVisible();
  await expect(page.getByText("2 line matches")).toBeVisible();
  await expect(page.getByText("Second line still needs search.").nth(1)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Candidate search query" })).toHaveValue("second reaction");
  await expect(page.getByRole("button", { name: "Unavailable" })).toBeVisible();
});

test("studio blocks auto attach after script edits stale the B-roll plan", async ({ page }) => {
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
            scriptText: "Original line needs proof.",
            intent: "Show proof.",
            timingHint: "proof",
            preferredTypes: ["proof"],
            query: "original proof",
            confirmed: false,
            candidates: [
              {
                id: "original-proof",
                type: "proof",
                title: "Original proof visual",
                url: "/generated/broll/original-proof.png",
                sourceUrl: "https://example.com/original",
                relevanceScore: 98,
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
  await page.route("**/generated/broll/original-proof.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();
  await expect(page.getByText("0/1 B-roll confirmed")).toBeVisible();

  await page.getByLabel("Base script").fill("Stewie: Edited line needs a different visual.");

  await expect(page.getByText(/Script changed after B-roll planning/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /Auto attach best/i }).first()).toBeDisabled();
  await expect(page.getByRole("button", { name: /Auto attach best/i }).first()).toHaveAttribute(
    "title",
    "Re-plan B-roll after script edits before auto-attaching picks.",
  );
  await expect(page.getByRole("button", { name: /Auto attach best/i }).last()).toBeDisabled();
  await expect(page.getByRole("button", { name: /Auto attach best/i }).last()).toHaveAttribute(
    "title",
    "Re-plan B-roll after script edits before auto-attaching picks.",
  );
});

test("studio re-plans and auto-attaches after script edits", async ({ page }) => {
  await page.route("**/api/studio/broll/plan", async (route) => {
    const request = route.request().postDataJSON() as { script?: string };
    const edited = request.script?.includes("Edited line needs updated proof") ?? false;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        planSource: "rules",
        slots: [
          {
            id: edited ? "slot-edited" : "slot-original",
            lineNumber: 1,
            speaker: "stewie",
            scriptText: edited ? "Edited line needs updated proof." : "Original line needs proof.",
            intent: edited ? "Show updated proof." : "Show original proof.",
            timingHint: "proof",
            preferredTypes: ["proof"],
            query: edited ? "edited updated proof" : "original proof",
            confirmed: false,
            candidates: [
              {
                id: edited ? "edited-proof" : "original-proof",
                type: "proof",
                title: edited ? "Edited updated proof visual" : "Original proof visual",
                url: edited ? "/generated/broll/edited-proof.png" : "/generated/broll/original-proof.png",
                sourceUrl: edited ? "https://example.com/edited" : "https://example.com/original",
                relevanceScore: 98,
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
  await page.route("**/generated/broll/*.png", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan \+ auto attach/i }).click();
  await expect(page.getByText("1/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Original proof visual" })).toBeVisible();

  await page.getByLabel("Base script").fill("Stewie: Edited line needs updated proof.");
  await expect(page.getByText(/Script changed after B-roll planning/i)).toBeVisible();

  await page.getByRole("button", { name: /Re-plan \+ auto attach/i }).click();
  await expect(page.getByText(/Re-planned 1 visual slot and auto-attached the best candidate for every line/i)).toBeVisible();
  await expect(page.getByText("1/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Edited updated proof visual" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Original proof visual" })).toHaveCount(0);
});

test("studio falls back to the source URL when a B-roll thumbnail fails", async ({ page }) => {
  let sourceImageRequests = 0;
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
                id: "thumbnail-fallback-proof",
                type: "proof",
                title: "Anthropic salary proof image",
                url: "/generated/broll/source-proof.png",
                thumbnailUrl: "/generated/broll/missing-thumbnail.png",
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
  await page.route("**/generated/broll/missing-thumbnail.png", async (route) => {
    await route.fulfill({ status: 404, body: "missing" });
  });
  await page.route("**/generated/broll/source-proof.png", async (route) => {
    sourceImageRequests += 1;
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();

  await expect.poll(() => sourceImageRequests, { timeout: 5_000 }).toBeGreaterThan(0);
  await expect(page.getByText("preview failed")).toHaveCount(0);
  await page.getByRole("button", { name: "Crop preview" }).click();
  await expect(page.getByText("Crop preview").last()).toBeVisible();
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  await expect(page.getByText("1/1 B-roll confirmed")).toBeVisible();
});

test("studio does not count source cards as renderable attached B-roll", async ({ page }) => {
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
            scriptText: "This source link is only the receipt.",
            intent: "Show source evidence.",
            timingHint: "proof",
            preferredTypes: ["proof"],
            query: "official source receipt",
            selectedCandidateId: "source-card",
            confirmed: true,
            candidates: [
              {
                id: "source-card",
                type: "proof",
                title: "Original source link",
                url: "card://source",
                sourceUrl: "https://example.com/source",
                evidenceText: "Source link attached for fact-checking.",
                relevanceScore: 100,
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

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();

  await expect(page.getByText("0/1 B-roll confirmed")).toBeVisible();
  await expect(page.getByText(/Attach B-roll picks for lines 1/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Unavailable" })).toHaveAttribute(
    "title",
    "Unavailable: source card only.",
  );
  await expect(page.getByRole("button", { name: /Build quality previews/i }).first()).toBeDisabled();
  await expect(page.getByRole("button", { name: /Build quality previews/i }).last()).toBeDisabled();
});

test("studio explains candidate search while B-roll search is running", async ({ page }) => {
  let finishSearch!: () => void;
  let markSearchStarted!: () => void;
  const searchStarted = new Promise<void>((resolve) => {
    markSearchStarted = resolve;
  });
  await page.route("**/api/studio/broll/search", async (route) => {
    markSearchStarted();
    await new Promise<void>((finish) => {
      finishSearch = finish;
    });
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ candidates: [] }),
    });
  });

  await page.route("**/api/studio/broll/plan", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        planSource: "rules",
        slots: [
          {
            id: "slot-search",
            lineNumber: 1,
            speaker: "stewie",
            scriptText: "This line needs a better proof image.",
            intent: "Show proof.",
            timingHint: "proof",
            preferredTypes: ["proof"],
            query: "better proof image",
            confirmed: false,
            candidates: [],
          },
        ],
      }),
    });
  });

  await page.goto("/studio");
  await page.getByRole("button", { name: /脚本 & B-roll/i }).click();
  await page.getByRole("button", { name: /Re-plan B-roll/i }).click();
  await expect(page.getByRole("textbox", { name: "Candidate search query" })).toHaveValue("better proof image");

  await page.getByRole("button", { name: /^Search$/ }).click();
  await searchStarted;
  await expect(page.getByRole("button", { name: /^Search$/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: /^Search$/ })).toHaveAttribute(
    "title",
    "Wait for B-roll planning or candidate search to finish.",
  );

  finishSearch();
  await expect(page.getByText("No proof candidates found for line 1. Try another mode or a more specific query.")).toBeVisible();
});

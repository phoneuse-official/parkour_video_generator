import { expect, test } from "@playwright/test";

test("create page consolidates creation into script and remix tabs", async ({
  page,
}) => {
  await page.goto("/create");
  await expect(
    page.getByRole("tab", { name: /Remix Existing Videos/i }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: /Create from Script/i }),
  ).toBeVisible();
  await page.getByRole("tab", { name: /Create from Script/i }).click();
  await expect(page.getByText("Required input type")).toBeVisible();
  await expect(page.getByRole("radio", { name: /Topic/i })).toHaveCount(0);
  await expect(page.getByRole("radio").nth(0)).toHaveAccessibleName(
    /From URL/i,
  );
  await expect(page.getByRole("radio", { name: /From URL/i })).toBeChecked();
  await expect(
    page.getByRole("radio", { name: /Paste script/i }),
  ).toBeVisible();
  await expect(page.getByRole("radio", { name: /From URL/i })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Idea/i })).toBeVisible();
  await expect(page.getByRole("textbox", { name: /URL/i })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Send to Studio/i }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: /Send to Studio/i }),
  ).toHaveAttribute("title", "Paste a url to start.");
  await expect(page.getByText("Reference/product")).toHaveCount(0);
  await expect(page.getByText("Manual script")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Create draft/i })).toHaveCount(
    0,
  );
  await expect(page.getByText(/Draft saved/i)).toHaveCount(0);
  await page.getByRole("tab", { name: /Remix Existing Videos/i }).click();
  await expect(
    page.getByRole("heading", { name: /Add source video/i }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /Choose characters/i }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: /Review and export/i }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Next page/i })).toBeDisabled();
});

test("remix deep links normalize to the first available step", async ({
  page,
}) => {
  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [],
        characters: [],
        subtitleTemplates: [],
      }),
    });
  });
  await page.route("**/api/worker/remix/sources**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        refreshing: false,
        catalogStale: false,
        sources: [],
        errorsByAuthor: {},
      }),
    });
  });

  await page.goto("/create?mode=remix&step=output");

  await expect(page).toHaveURL(/step=source/);
  await expect(
    page.getByRole("heading", { name: /^Add source video$/ }),
  ).toBeVisible();
});

test("create can prefill from an idea", async ({ page }) => {
  await page.goto("/create?seed=idea&text=AI%20interview%20panic");
  await expect(page.getByRole("radio", { name: /Idea/i })).toBeChecked();
  await expect(page.getByRole("textbox", { name: /Idea/i })).toHaveValue(
    "AI interview panic",
  );
});

test("create sends pasted scripts directly to Studio script editing", async ({
  page,
}) => {
  const pastedScript = [
    "Stewie: This handoff needs to land on the editable script.",
    "Peter: Wait, not hidden back on the source checkpoint?",
    "Stewie: Correct. The next action should be B-roll planning.",
  ].join("\n");

  await page.goto("/create");
  await page.getByRole("radio", { name: /Paste script/i }).check();
  await page.getByRole("textbox", { name: /Script/i }).fill(pastedScript);
  await page.getByRole("button", { name: /Send to Studio/i }).click();

  await expect(page).toHaveURL(/\/studio/);
  await expect(
    page.getByText(/Loaded pasted script from Create/i),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: /BASE SCRIPT/i })).toHaveValue(
    pastedScript,
  );
  await expect(
    page.getByRole("button", { name: /Re-plan B-roll/i }),
  ).toBeVisible();
});

test("create goes straight to variant generation without draft creation", async ({
  page,
}) => {
  await page.goto("/create?mode=script");
  await page
    .getByRole("textbox", { name: /URL/i })
    .fill(`https://example.com/test-${Date.now()}`);
  await expect(page.getByRole("button", { name: /Create draft/i })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: /Send to Studio/i }),
  ).toBeEnabled();
});

test("generate variants rewrites ideas into Minecraft parkour scripts", async ({
  page,
}) => {
  const rewrittenScript = `Stewie: Your fake reference check just exposed the whole blacklist.
Peter: Wait, one fake recruiter call proved your old boss was blocking you?
Stewie: Exactly, because the same lie repeated twice is not a coincidence.
Peter: So the resume was not the problem.
Stewie: The hidden reference was the problem, and that changes the whole move.
Peter: That is terrifying.
Stewie: Document it, route it through a lawyer, and stop guessing in silence.`;
  const mockGenerateResponse = {
    fps: 30,
    companyId: "interviewcoder",
    companyAssetFolder: "interviewcoder",
    background: null,
    segments: [
      {
        id: "seg-000",
        lineNumber: 1,
        text: "Your fake reference check just exposed the whole blacklist.",
        speaker: "stewie",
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
  const transformBodies: Array<Record<string, unknown>> = [];

  await page.route("**/api/social/transform", async (route) => {
    const transformBody = (await route.request().postDataJSON()) as Record<
      string,
      unknown
    >;
    transformBodies.push(transformBody);
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        kind: "accepted",
        companyId: "interviewcoder",
        originalPost: transformBody.post,
        recommendedVariantId: "story-proof",
        variants: [
          {
            id: "story-proof",
            angle: "Proof-first story",
            title: "Blacklist proof loop",
            hook: "Your fake reference check exposed the hidden blocker.",
            script: rewrittenScript,
            caption: "Your resume is not always the problem.",
            cta: "Comment CHECKLIST and I will send the reference audit.",
            visualBeats: ["Minecraft jump", "Receipts", "Lawyer note"],
            score: 91,
          },
          {
            id: "recruiter-call",
            angle: "Recruiter call reveal",
            title: "Reference trap",
            hook: "One fake call showed the entire job search leak.",
            script: rewrittenScript.replace(
              "fake reference check",
              "recruiter test call",
            ),
            caption: "Audit the hidden parts of the hiring process.",
            cta: "Comment AUDIT.",
            visualBeats: ["Minecraft ladder", "Phone screen", "Notes"],
            score: 88,
          },
          {
            id: "hidden-boss",
            angle: "Hidden boss blocker",
            title: "Boss blacklist",
            hook: "Your ex-boss can quietly ruin the funnel.",
            script: rewrittenScript.replace("blacklist", "reference leak"),
            caption: "Stop guessing why offers disappear.",
            cta: "Comment OFFER.",
            visualBeats: ["Bridge", "Inbox", "Checklist"],
            score: 86,
          },
          {
            id: "paper-trail",
            angle: "Paper trail move",
            title: "Document the leak",
            hook: "The fix is not more applications. It is proof.",
            script: rewrittenScript.replace(
              "Document it",
              "Build the paper trail",
            ),
            caption: "Make the hidden blocker visible.",
            cta: "Comment PROOF.",
            visualBeats: ["Parkour sprint", "Document", "Export"],
            score: 84,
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

  await page.goto("/create?seed=idea&text=AI%20interview%20panic");
  await page.getByRole("button", { name: /Send to Studio/i }).click();

  await expect(page).toHaveURL(/\/studio/);
  await expect
    .poll(() => transformBodies.length, { timeout: 5_000 })
    .toBeGreaterThan(0);
  const transformBody = transformBodies[0];
  if (!transformBody) {
    throw new Error("Expected Create handoff to call /api/social/transform.");
  }
  expect(transformBody.source).toBe("discovery");
  expect((transformBody.post as { postText?: string }).postText).toBe(
    "AI interview panic",
  );
  await expect(page.getByRole("textbox", { name: /BASE SCRIPT/i })).toHaveValue(
    /Stewie: Your fake reference check/,
  );
  await expect(
    page.getByRole("button", { name: /Build quality previews/i }).first(),
  ).toBeVisible();
  await expect(page.getByText("Best script - no B-roll")).toHaveCount(0);
});

test("studio clears consumed Create handoff when rewrite fails", async ({
  page,
}) => {
  const storageKey = "parkourforge:create-studio-handoff";
  const backupKey = "parkourforge:create-studio-handoff-backup";
  const handoff = {
    version: 1,
    sourceKind: "idea",
    title: "Idea: fragile handoff",
    text: "AI interview panic",
    autoBuild: true,
    createdAt: Date.now(),
  };

  await page.addInitScript(
    ({ storageKey, backupKey, handoff }) => {
      const payload = JSON.stringify(handoff);
      window.localStorage.setItem(storageKey, payload);
      window.localStorage.setItem(backupKey, payload);
    },
    { storageKey, backupKey, handoff },
  );

  await page.route("**/api/social/transform", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "rewrite unavailable" }),
    });
  });

  await page.goto("/studio");
  await expect(page.getByText("rewrite unavailable")).toBeVisible();
  await expect(
    page.getByText(/local 9-line script fallback is loaded/i),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Re-plan \+ auto attach/i }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: /BASE SCRIPT/i })).toHaveValue(
    /Stewie: The brutal part of coding interviews is not the problem\./,
  );
  await expect(
    page.getByRole("button", { name: /Re-plan B-roll/i }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(
        ([storageKey, backupKey]) => ({
          primary: window.localStorage.getItem(storageKey),
          backup: window.localStorage.getItem(backupKey),
        }),
        [storageKey, backupKey],
      ),
    )
    .toEqual({ primary: null, backup: null });
});

test("remix URL intake can queue a worker job with default character tracks", async ({
  page,
}) => {
  const preflightRequests: Array<Record<string, unknown>> = [];
  const jobRequests: Array<Record<string, unknown>> = [];

  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [],
        characters: [
          {
            id: "stewie_clean",
            label: "Stewie Clean",
            slot: "left",
            assetPath: "/assets/stewie.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_clean",
            label: "Peter Clean",
            slot: "right",
            assetPath: "/assets/peter.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_interviewcoder",
            label: "InterviewCoder Peter",
            slot: "right",
            assetPath: "/assets/peter-interviewcoder.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
        ],
        subtitleTemplates: [
          { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        ],
        hardAds: [
          {
            id: "ad_interviewcoder",
            label: "InterviewCoder CTA",
            brand: "InterviewCoder",
            variant: "Strong CTA",
            enabled: true,
            health: "available",
            videoUrl: "/api/hard-ads/ad_interviewcoder/video",
          },
        ],
      }),
    });
  });

  await page.route(
    "**/api/worker/hard-ads/ad_interviewcoder/video",
    async (route) => {
      await route.fulfill({
        status: 206,
        contentType: "video/mp4",
        body: Buffer.from([0]),
      });
    },
  );

  await page.route("**/api/worker/intake", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        inputType: "video",
        inputValue: "https://www.instagram.com/p/DS-tWvXE8mn/",
        sourceVideos: [
          {
            id: "reel_DS-tWvXE8mn",
            title: "Instagram video DS-tWvXE8mn",
            caption: "Instagram video DS-tWvXE8mn",
            sourceType: "video",
            sourceLabel: "Instagram video",
            sourceRef: "https://www.instagram.com/p/DS-tWvXE8mn/",
            previewUrl: "/api/instagram-preview/DS-tWvXE8mn",
            durationLabel: "Duration pending",
            selected: true,
          },
        ],
      }),
    });
  });

  await page.route("**/api/worker/remix/preflight", async (route) => {
    preflightRequests.push(
      (await route.request().postDataJSON()) as Record<string, unknown>,
    );
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        blockingIssues: [],
        checks: [
          {
            id: "ffmpeg",
            label: "FFmpeg",
            ok: true,
            required: true,
            message: "Ready",
          },
        ],
      }),
    });
  });

  await page.route("**/api/worker/jobs", async (route) => {
    const body = (await route.request().postDataJSON()) as Record<
      string,
      unknown
    >;
    jobRequests.push(body);
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        jobs: [
          {
            id: "job_remix_test",
            title: "Instagram video DS-tWvXE8mn",
            status: "QUEUED",
            phase: "Waiting for slot",
            progress: 0,
            renderEngine: "worker-ffmpeg",
            createdAt: "2026-05-29T00:00:00Z",
            updatedAt: "2026-05-29T00:00:00Z",
            sourceType: "video",
            sourceLabel: "Instagram video",
            sourceRef: "https://www.instagram.com/p/DS-tWvXE8mn/",
            selectedCharacterIds: ["stewie_clean", "peter_clean"],
            subtitleTemplateId: "signal-yellow",
            subtitlePosition: "bottom",
            resolution: "1080x1920",
            projectMode: "growth",
            scriptInputMode: "remix",
            hardAdId: null,
          },
        ],
      }),
    });
  });

  await page.goto("/create?mode=remix");
  await expect(page.getByRole("button", { name: /Load URL/i })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Load URL/i })).toHaveAttribute(
    "title",
    "Paste a source video URL before loading.",
  );
  await expect(
    page.getByRole("button", { name: /^Next page$/ }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: /^Next page$/ }),
  ).toHaveAttribute(
    "title",
    "Load or upload at least one source video before generating remix videos.",
  );
  await expect(page.getByRole("button", { name: /^Select all$/ })).toHaveCount(
    0,
  );
  await page
    .getByPlaceholder("Instagram reel, profile, or direct video URL")
    .fill("https://www.instagram.com/p/DS-tWvXE8mn/");
  await page.getByRole("button", { name: /^Load URL$/ }).click();

  await expect(page.getByText("Instagram video DS-tWvXE8mn")).toBeVisible();
  await page.getByRole("button", { name: /^Next page$/ }).click();
  await expect(page).toHaveURL(/step=characters/);
  await expect(
    page.getByRole("heading", { name: /^Choose characters$/ }),
  ).toBeFocused();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: /Select Peter appearance: Peter Clean/i,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", {
      name: /Select Peter appearance: Peter Clean/i,
    })
    .click();
  const characterDialog = page.getByRole("dialog");
  await expect(characterDialog).toBeVisible();
  await expect(
    characterDialog.getByRole("radio", { name: /^Peter Clean$/ }),
  ).toBeChecked();
  await expect(
    characterDialog.getByRole("radio", { name: /^InterviewCoder Peter$/ }),
  ).not.toBeChecked();
  const peterClean = characterDialog.getByRole("radio", {
    name: /^Peter Clean$/,
  });
  const interviewCoderPeter = characterDialog.getByRole("radio", {
    name: /^InterviewCoder Peter$/,
  });
  await expect(peterClean).toBeFocused();
  await peterClean.focus();
  await peterClean.press("ArrowRight");
  await expect(interviewCoderPeter).toBeChecked();
  await expect(characterDialog).toBeVisible();
  await interviewCoderPeter.press("ArrowLeft");
  await expect(peterClean).toBeChecked();
  await characterDialog.getByRole("button", { name: /^Done$/ }).click();
  await expect(characterDialog).toBeHidden();
  await page.getByRole("button", { name: /^Next page$/ }).click();
  await expect(page).toHaveURL(/step=output/);
  await expect(
    page.getByRole("heading", { name: /^Review and export$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /^Review and export$/ }),
  ).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/step=characters/);
  await expect(
    page.getByRole("heading", { name: /^Choose characters$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /^Choose characters$/ }),
  ).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/\/create\?mode=remix$/);
  await expect(
    page.getByRole("heading", { name: /^Add source video$/ }),
  ).toBeVisible();
  await page.goForward();
  await expect(
    page.getByRole("heading", { name: /^Choose characters$/ }),
  ).toBeVisible();
  await page.goForward();
  await expect(
    page.getByRole("heading", { name: /^Review and export$/ }),
  ).toBeVisible();
  await page.locator("summary").filter({ hasText: "Output settings" }).click();
  await expect(page.getByRole("button", { name: /No Ad/i })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /InterviewCoder CTA/i }),
  ).toBeVisible();
  await page.getByLabel("Variants per source").fill("4");
  await page.getByRole("button", { name: /Generate 4 remix videos/i }).click();

  await expect.poll(() => preflightRequests.length, { timeout: 5_000 }).toBe(1);
  await expect.poll(() => jobRequests.length, { timeout: 5_000 }).toBe(1);
  expect(preflightRequests[0]?.variantCount).toBe(4);
  expect(jobRequests[0]?.selectedCharacterIds).toEqual([
    "stewie_clean",
    "peter_clean",
  ]);
  expect(jobRequests[0]?.hardAdId).toBe("");
  expect(jobRequests[0]?.variantCount).toBe(4);
  expect(jobRequests[0]?.variationStrategy).toBe("balanced");
  await expect(page).toHaveURL(/\/remix$/);
  await expect(page.getByText("Queued 4 remix videos.")).toBeVisible();
});

test("remix upload adds and selects a local source video", async ({ page }) => {
  let finishUpload!: () => void;
  const uploadCanFinish = new Promise<void>((resolve) => {
    finishUpload = resolve;
  });
  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [],
        characters: [
          {
            id: "stewie_clean",
            label: "Stewie Clean",
            slot: "left",
            assetPath: "/assets/stewie.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_clean",
            label: "Peter Clean",
            slot: "right",
            assetPath: "/assets/peter.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
        ],
        subtitleTemplates: [
          { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        ],
      }),
    });
  });

  await page.route("**/api/worker/intake/upload", async (route) => {
    await uploadCanFinish;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        inputType: "upload",
        inputValue: "clip.mp4",
        sourceVideos: [
          {
            id: "upload_video_test",
            title: "Uploaded source",
            caption: "Uploaded source",
            sourceType: "upload",
            sourceLabel: "Local file",
            sourceRef: "upload:clip.mp4",
            previewUrl: "/api/uploads/clip.mp4",
            durationLabel: "00:12",
            selected: true,
          },
        ],
      }),
    });
  });

  await page.goto("/create?mode=remix");
  await page.getByLabel("Upload MP4").setInputFiles({
    name: "clip.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("fake mp4 bytes"),
  });

  await expect(page.getByText("Uploading clip.mp4...")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Uploading..." }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Uploading..." }),
  ).toHaveAttribute("title", "Wait for the current Remix action to finish.");
  finishUpload();
  await expect(
    page.getByText("Uploaded 1 local video from clip.mp4."),
  ).toBeVisible();
  const sourceCheckbox = page.getByRole("checkbox", {
    name: "Select Uploaded source",
  });
  await expect(sourceCheckbox).toBeVisible();
  await expect(sourceCheckbox).toBeChecked();
});

test("remix upload shows readable text for non-JSON server failures", async ({
  page,
}) => {
  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [],
        characters: [
          {
            id: "stewie_clean",
            label: "Stewie Clean",
            slot: "left",
            assetPath: "/assets/stewie.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_clean",
            label: "Peter Clean",
            slot: "right",
            assetPath: "/assets/peter.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
        ],
        subtitleTemplates: [
          { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        ],
      }),
    });
  });

  await page.route("**/api/worker/intake/upload", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "text/html",
      body: "<html>Internal Server Error</html>",
    });
  });
  await page.route("**/api/local-upload", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "text/html",
      body: "<html>Internal Server Error</html>",
    });
  });

  await page.goto("/create?mode=remix");
  await page.getByLabel("Upload MP4").setInputFiles({
    name: "clip.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("fake mp4 bytes"),
  });

  await expect(
    page.getByRole("alert").filter({ hasText: "Upload failed with HTTP 500" }),
  ).toBeVisible();
});

test("remix create keeps active work visible and opens the task center", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const recentUpdatedAt = new Date().toISOString();
  const baseJob = {
    title: "Active source batch",
    phase: "Rendering",
    renderEngine: "worker-ffmpeg",
    createdAt: "2026-07-15T07:00:00Z",
    updatedAt: recentUpdatedAt,
    sourceType: "video",
    sourceLabel: "Uploaded file",
    sourceRef: "",
    selectedCharacterIds: ["stewie_clean", "peter_clean"],
    subtitleTemplateId: "signal-yellow",
    subtitlePosition: "bottom",
    resolution: "1080x1920",
    projectMode: "growth",
    scriptInputMode: "remix",
  };

  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [
          {
            ...baseJob,
            id: "job_active_parent",
            status: "PROCESSING",
            progress: 42,
          },
          {
            ...baseJob,
            id: "job_active_variant_1",
            parentJobId: "job_active_parent",
            variantIndex: 1,
            status: "COMPLETED",
            progress: 100,
          },
          {
            ...baseJob,
            id: "job_queued_parent",
            title: "Queued source batch",
            status: "QUEUED",
            progress: 0,
            updatedAt: recentUpdatedAt,
          },
          {
            ...baseJob,
            id: "job_queued_variant_1",
            parentJobId: "job_queued_parent",
            variantIndex: 1,
            title: "Queued source batch",
            status: "QUEUED",
            progress: 0,
            updatedAt: recentUpdatedAt,
          },
          {
            ...baseJob,
            id: "job_failed_attention",
            title: "Failed source batch",
            status: "FAILED",
            progress: 12,
            errorMessage: "Worker output was not created.",
            updatedAt: recentUpdatedAt,
          },
          {
            ...baseJob,
            id: "job_completed_history",
            title: "Completed source batch",
            status: "COMPLETED",
            progress: 100,
            finalPath: "/tmp/job_completed_history.mp4",
            updatedAt: "2026-07-14T07:07:00Z",
          },
          {
            ...baseJob,
            id: "job_held_capacity",
            title: "Held capacity batch",
            status: "PAUSED",
            phase: "Paused by user",
            progress: 0,
            updatedAt: recentUpdatedAt,
          },
        ],
        characters: [
          {
            id: "stewie_clean",
            label: "Stewie Clean",
            slot: "left",
            assetPath: "/assets/stewie.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_clean",
            label: "Peter Clean",
            slot: "right",
            assetPath: "/assets/peter.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
        ],
        subtitleTemplates: [
          { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        ],
      }),
    });
  });

  await page.goto("/create?mode=remix");
  const liveWindow = page.locator("[data-spatial-live-window]");
  await expect(liveWindow).toBeVisible();
  await expect(liveWindow).toContainText("3 active");
  await expect(liveWindow).toContainText("1 failed");
  await expect(liveWindow.locator("summary")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Active source batch")).toBeVisible();
  await expect(page.getByText("Queued source batch")).toBeVisible();
  await expect(page.getByText("Failed source batch")).toBeVisible();
  await expect(page.getByText("1/2 complete")).toBeVisible();
  await page.getByRole("link", { name: /Open Remix/i }).click();
  await expect(page).toHaveURL(/\/jobs#remix-jobs$/);
  await expect(
    page.getByRole("tab", { name: /Running/i }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("article", { name: "Active source batch" }),
  ).toBeVisible();
  await expect(
    page.getByRole("article", { name: "Failed source batch" }),
  ).toHaveCount(0);

  await page.getByRole("tab", { name: /Needs attention/i }).click();
  await expect(
    page.getByRole("article", { name: "Failed source batch" }),
  ).toBeVisible();
  await expect(
    page.getByRole("article", { name: "Active source batch" }),
  ).toHaveCount(0);
  await expect(page.getByText("Held capacity batch")).toHaveCount(0);

  await page.getByRole("tab", { name: /On hold/i }).click();
  await expect(
    page.getByRole("article", { name: "Held capacity batch" }),
  ).toBeVisible();
  await expect(page.getByText("Failed source batch")).toHaveCount(0);

  await page.getByRole("tab", { name: /Completed/i }).click();
  await expect(
    page.getByRole("article", { name: "Completed source batch" }),
  ).toBeVisible();
  await expect(
    page.getByRole("article", { name: "Failed source batch" }),
  ).toHaveCount(0);
});

test("remix task mutations refresh after an older poll finishes", async ({
  page,
}) => {
  let bootstrapCalls = 0;
  let paused = false;
  let releaseStaleBootstrap!: () => void;
  const staleBootstrapCanFinish = new Promise<void>((resolve) => {
    releaseStaleBootstrap = resolve;
  });
  const job = (status: "PROCESSING" | "PAUSED") => ({
    id: "job_poll_race",
    title: "Race source batch",
    status,
    phase: status === "PROCESSING" ? "Rendering" : "Paused by user",
    progress: status === "PROCESSING" ? 35 : 0,
    renderEngine: "worker-ffmpeg",
    createdAt: "2026-07-15T07:00:00Z",
    updatedAt: "2026-07-15T07:05:00Z",
    sourceType: "video",
    sourceLabel: "Uploaded file",
    sourceRef: "",
    selectedCharacterIds: ["stewie_clean", "peter_clean"],
    subtitleTemplateId: "signal-yellow",
    subtitlePosition: "bottom",
    resolution: "1080x1920",
    projectMode: "growth",
    scriptInputMode: "remix",
  });

  await page.route("**/api/worker/bootstrap", async (route) => {
    bootstrapCalls += 1;
    if (bootstrapCalls === 2) {
      await staleBootstrapCanFinish;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [job(paused && bootstrapCalls >= 3 ? "PAUSED" : "PROCESSING")],
        characters: [
          {
            id: "stewie_clean",
            label: "Stewie Clean",
            slot: "left",
            assetPath: "/assets/stewie.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_clean",
            label: "Peter Clean",
            slot: "right",
            assetPath: "/assets/peter.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
        ],
        subtitleTemplates: [
          { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        ],
      }),
    });
  });

  await page.route("**/api/worker/jobs/batch-action", async (route) => {
    paused = true;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        action: "pause",
        changed: ["job_poll_race"],
        skipped: [],
        missing: [],
        jobs: [job("PAUSED")],
      }),
    });
    releaseStaleBootstrap();
  });

  await page.goto("/remix");
  await page
    .getByRole("checkbox", { name: "Select Race source batch" })
    .first()
    .check();
  await expect
    .poll(() => bootstrapCalls, { timeout: 7_000 })
    .toBeGreaterThanOrEqual(2);

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /Pause selected/ }).click();

  await expect
    .poll(() => bootstrapCalls, { timeout: 5_000 })
    .toBeGreaterThanOrEqual(3);
  await expect(page.getByText("Paused").first()).toBeVisible();
  await expect(page.getByText(/Running 35%/)).toHaveCount(0);
});

test("remix completed job preview opens in-place as a dialog", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 832 });
  const previewHref = `/assets/reactions/s09-giphy-i-need-this-crying-gif.mp4?expires=${Math.floor(Date.now() / 1000) + 600}&sig=test`;
  await page.route("**/api/library/remix-links", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        links: { job_preview_test: previewHref },
      }),
    });
  });
  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [
          {
            id: "job_preview_test",
            title:
              "Completed source variant with a deliberately long caption that wraps across multiple lines without clipping the native video progress controls",
            status: "COMPLETED",
            phase: "Ready to review",
            progress: 100,
            renderEngine: "worker-ffmpeg",
            createdAt: "2026-05-29T00:00:00Z",
            updatedAt: "2026-05-29T00:00:00Z",
            sourceType: "video",
            sourceLabel: "Uploaded file",
            sourceRef: "",
            selectedCharacterIds: ["stewie_clean", "peter_clean"],
            subtitleTemplateId: "signal-yellow",
            subtitlePosition: "bottom",
            resolution: "1080x1920",
            projectMode: "growth",
            scriptInputMode: "remix",
            previewUrl: "/api/jobs/job_preview_test/download",
            finalPath: "/tmp/job_preview_test.mp4",
          },
        ],
        characters: [
          {
            id: "stewie_clean",
            label: "Stewie Clean",
            slot: "left",
            assetPath: "/assets/stewie.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_clean",
            label: "Peter Clean",
            slot: "right",
            assetPath: "/assets/peter.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
        ],
        subtitleTemplates: [
          { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        ],
      }),
    });
  });

  await page.goto("/remix");
  await expect(
    page.getByRole("tab", { name: /Completed/i }),
  ).toHaveAttribute("aria-selected", "true");
  const previewButton = page.getByRole("button", { name: /^Preview$/ });
  await previewButton.click();

  const dialog = page.getByRole("dialog", { name: /Preview remix output/i });
  await expect(dialog).toBeVisible();
  const closePreviewButton = dialog.getByRole("button", {
    name: /Close preview/i,
  });
  await expect(closePreviewButton).toBeFocused();
  await expect(dialog.locator("video")).toHaveAttribute(
    "src",
    /s09-giphy-i-need-this-crying-gif\.mp4/,
  );
  const sectionBox = await dialog.locator("section").boundingBox();
  const videoBox = await dialog.locator("video").boundingBox();
  expect(sectionBox).not.toBeNull();
  expect(videoBox).not.toBeNull();
  expect((videoBox?.y ?? 0) + (videoBox?.height ?? 0)).toBeLessThanOrEqual(
    (sectionBox?.y ?? 0) + (sectionBox?.height ?? 0),
  );
  await closePreviewButton.click();
  await expect(dialog).toBeHidden();
  await expect(previewButton).toBeFocused();
});

test("remix preflight failure stops queueing before worker jobs are created", async ({
  page,
}) => {
  let jobRequests = 0;

  await page.route(
    "**/api/worker/hard-ads/ad_interviewcoder/video",
    async (route) => {
      await route.fulfill({
        status: 206,
        contentType: "video/mp4",
        body: Buffer.from([0]),
      });
    },
  );

  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [],
        characters: [
          {
            id: "stewie_clean",
            label: "Stewie Clean",
            slot: "left",
            assetPath: "/assets/stewie.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_clean",
            label: "Peter Clean",
            slot: "right",
            assetPath: "/assets/peter.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_interviewcoder",
            label: "InterviewCoder Peter",
            slot: "right",
            assetPath: "/assets/peter-interviewcoder.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
        ],
        subtitleTemplates: [
          { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        ],
        hardAds: [
          {
            id: "ad_interviewcoder",
            label: "InterviewCoder CTA",
            brand: "InterviewCoder",
            variant: "Strong CTA",
            enabled: true,
            health: "available",
            videoUrl: "/api/hard-ads/ad_interviewcoder/video",
          },
        ],
      }),
    });
  });

  await page.route("**/api/worker/intake", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        sourceVideos: [
          {
            id: "source_upload",
            title: "Uploaded source",
            caption: "Uploaded source",
            sourceType: "upload",
            sourceLabel: "Local file",
            sourceRef: "upload:source.mp4",
            selected: true,
          },
        ],
      }),
    });
  });

  await page.route("**/api/worker/remix/preflight", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        blockingIssues: [
          "HEYTOKEN_API_BASE and HEYTOKEN_API_KEY are missing from the root .env.local.",
        ],
        checks: [
          {
            id: "provider-env",
            label: "Gemini provider",
            ok: false,
            required: true,
            message:
              "HEYTOKEN_API_BASE and HEYTOKEN_API_KEY are missing from the root .env.local.",
          },
        ],
      }),
    });
  });

  await page.route("**/api/worker/jobs", async (route) => {
    jobRequests += 1;
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        detail: "Jobs should not be queued after failed preflight.",
      }),
    });
  });

  await page.goto("/create?mode=remix");
  await page
    .getByPlaceholder("Instagram reel, profile, or direct video URL")
    .fill("https://example.com/source.mp4");
  await page.getByRole("button", { name: /^Load URL$/ }).click();
  await expect(page.getByText("Uploaded source")).toBeVisible();
  await page.getByRole("button", { name: /^Next page$/ }).click();
  await page.getByRole("button", { name: /^Next page$/ }).click();
  await page.getByRole("button", { name: /Generate 1 remix video/i }).click();

  await expect(page.getByText("Remix setup needs attention")).toBeVisible();
  await expect(
    page
      .locator("li")
      .filter({ hasText: "Gemini provider" })
      .filter({ hasText: "HEYTOKEN_API_BASE and HEYTOKEN_API_KEY" }),
  ).toBeVisible();
  expect(jobRequests).toBe(0);
});

test("remix failed jobs show readable recovery instead of raw traces", async ({
  page,
}) => {
  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: [
          {
            id: "job_failed_trace",
            title: "Broken source variant",
            status: "FAILED",
            phase: "Failed",
            progress: 8,
            renderEngine: "worker-ffmpeg",
            createdAt: "2026-05-29T00:00:00Z",
            updatedAt: "2026-05-29T00:00:00Z",
            errorMessage:
              "Exclusive batch run manifest at /data/parkourforge/runs/old/manifest.json is malformed",
            sourceType: "video",
            sourceLabel: "Uploaded file",
            selectedCharacterIds: ["stewie_clean", "peter_clean"],
            subtitleTemplateId: "signal-yellow",
            subtitlePosition: "bottom",
            resolution: "1080x1920",
            projectMode: "growth",
            scriptInputMode: "remix",
          },
        ],
        characters: [
          {
            id: "stewie_clean",
            label: "Stewie Clean",
            slot: "left",
            assetPath: "/assets/stewie.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
          {
            id: "peter_clean",
            label: "Peter Clean",
            slot: "right",
            assetPath: "/assets/peter.png",
            previewUrl: "",
            voiceId: "",
            description: "",
          },
        ],
        subtitleTemplates: [
          { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        ],
      }),
    });
  });

  await page.goto("/remix");
  await expect(
    page.getByRole("tab", { name: /Completed/i }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Batch failed")).toHaveCount(0);
  await page.getByRole("tab", { name: /Needs attention/i }).click();

  await expect(page.getByText("Batch failed")).toBeVisible();
  await expect(
    page.getByText(/Open the task details or server log before retrying/i),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Retry$/ })).toBeVisible();
  await expect(
    page.getByText(/Exclusive batch run manifest|\/data\/parkourforge/),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Show details/i }),
  ).toBeVisible();
});

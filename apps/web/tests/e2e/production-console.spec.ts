import { expect, test } from "@playwright/test";

test("production console exposes scale controls", async ({ page }) => {
  let started = false;
  const startPayloads: Array<Record<string, unknown>> = [];
  await page.route("**/api/production/workers", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        count: 1,
        runtime: "sqlite",
        workers: [
          {
            workerId: "worker-test",
            pid: 123,
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            baseUrl: "http://127.0.0.1:3000",
            concurrency: { source: 1, script: 1, prepare: 1, render: 1, upload: 1 },
          },
        ],
      }),
    });
  });
  await page.route("**/api/production/daily100", async (route) => {
    if (route.request().method() === "POST") {
      started = true;
      startPayloads.push((await route.request().postDataJSON()) as Record<string, unknown>);
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          job: {
            id: "daily-test",
            status: "running",
            targetVideos: 100,
            batchSize: 5,
            maxBatches: 28,
            productionMode: "fast",
            renderQuality: "draft",
            scanFirst: true,
            producedCount: 0,
            readyToPostCount: 0,
            viralCandidateCount: 0,
            failedBatchCount: 0,
            currentBatch: 0,
            queueDepths: {
              source: 1,
              script: 0,
              prepare: 0,
              render: 0,
              upload: 0,
            },
            recentEvents: [],
            errors: [],
            lastMessage: "Daily100 queued for test.",
          },
        }),
      });
      return;
    }

    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ job: started ? { id: "daily-test", status: "running" } : null }),
    });
  });

  await page.goto("/production");
  await expect(page.getByRole("heading", { name: "Daily100 Production", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Daily100 and service workers", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Daily100 queue", exact: true, level: 2 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fast preview" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Final quality" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Test renders" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Post-ready renders" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Find new ideas first" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Daily100" })).toBeEnabled();

  await page.getByRole("button", { name: "Daily10", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start Daily10", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Start Daily10", exact: true }).click();
  expect(startPayloads[0]?.targetVideos).toBe(10);
  await expect(page.getByText("Daily100 queued for test.")).toBeVisible();
  await expect(page.getByText("1").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Daily25", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Daily25", exact: true })).toHaveAttribute(
    "title",
    "Stop the current Daily100 run before changing settings.",
  );
  await expect(page.getByRole("button", { name: "Final quality" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Post-ready renders" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Find new ideas first" })).toBeDisabled();
});

test("production console shows worker startup while waiting for heartbeat", async ({ page }) => {
  let workerStartRequests = 0;
  let dailyStartRequests = 0;
  await page.route("**/api/production/workers", async (route) => {
    if (route.request().method() === "POST") {
      workerStartRequests += 1;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          started: true,
          count: 0,
          runtime: "sqlite",
          message: "Production worker started. Waiting for heartbeat...",
        }),
      });
      return;
    }

    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ count: 0, runtime: "sqlite", workers: [] }),
    });
  });
  await page.route("**/api/production/daily100", async (route) => {
    if (route.request().method() === "POST") {
      dailyStartRequests += 1;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ job: null }),
    });
  });

  await page.goto("/production");
  await expect(page.getByRole("button", { name: "Start production worker" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start worker first", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Start worker first", exact: true }).click();
  expect(workerStartRequests).toBe(1);
  expect(dailyStartRequests).toBe(0);
  await expect(page.getByText("Production worker starting")).toBeVisible();
  await expect(page.getByRole("button", { name: "Waiting for heartbeat" }).first()).toBeDisabled();
  await expect(page.getByRole("button", { name: "Waiting for heartbeat" }).first()).toHaveAttribute(
    "title",
    "Waiting for the production worker heartbeat.",
  );
  await expect(page.getByText("Production worker start was requested. Waiting for the first heartbeat.")).toBeVisible();
});

test("production console surfaces worker status check failures", async ({ page }) => {
  await page.route("**/api/production/workers", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "worker status endpoint failed" }),
    });
  });
  await page.route("**/api/production/daily100", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ job: null }),
    });
  });

  await page.goto("/production");
  await expect(page.getByText("status error")).toBeVisible();
  await expect(page.getByText(/Production worker status check failed: worker status endpoint failed/i)).toBeVisible();
  await expect(page.getByText("Production worker status check failed", { exact: true })).toBeVisible();
  await expect(page.getByText(/Daily100 cannot tell whether production workers are available: worker status endpoint failed/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Daily100", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Start Daily100", exact: true })).toHaveAttribute(
    "title",
    "Fix the production worker status check before starting Daily100.",
  );
  await expect(page.getByRole("button", { name: "Start production worker" })).toHaveCount(0);
});

test("production background refresh does not block start controls", async ({ page }) => {
  let blockNextDailyGet = false;
  let releaseSecondGet: () => void = () => undefined;
  let markSecondGetStarted: () => void = () => undefined;
  const secondGetStarted = new Promise<void>((resolve) => {
    markSecondGetStarted = resolve;
  });
  await page.route("**/api/production/daily100", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          job: {
            id: "daily-started",
            status: "running",
            targetVideos: 100,
            batchSize: 5,
            maxBatches: 28,
            productionMode: "fast",
            renderQuality: "draft",
            scanFirst: true,
            producedCount: 0,
            readyToPostCount: 0,
            currentBatch: 0,
            queueDepths: { source: 1, script: 0, prepare: 0, render: 0, upload: 0 },
            recentEvents: [],
            lastMessage: "Daily100 started from an unblocked control.",
          },
        }),
      });
      return;
    }

    if (blockNextDailyGet) {
      blockNextDailyGet = false;
      markSecondGetStarted();
      await new Promise<void>((release) => {
        releaseSecondGet = release;
      });
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ job: null }),
    });
  });

  await page.route("**/api/production/workers", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        count: 1,
        runtime: "sqlite",
        workers: [
          {
            workerId: "worker-ready",
            pid: 123,
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            baseUrl: "http://127.0.0.1:3000",
            concurrency: { source: 1, script: 1, prepare: 1, render: 1, upload: 1 },
          },
        ],
      }),
    });
  });

  await page.goto("/production");
  await expect(page.getByRole("button", { name: "Start Daily100", exact: true })).toBeEnabled();

  blockNextDailyGet = true;
  await secondGetStarted;
  await expect(page.getByRole("button", { name: "Start Daily100", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Start Daily100", exact: true }).click();
  await expect(page.getByText("Daily100 started from an unblocked control.")).toBeVisible();
  releaseSecondGet();
});

test("production console explains failed runs and allows a fresh start", async ({ page }) => {
  await page.route("**/api/production/workers", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        count: 1,
        runtime: "sqlite",
        workers: [
          {
            workerId: "worker-ready",
            pid: 123,
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            baseUrl: "http://127.0.0.1:3000",
            concurrency: { source: 1, script: 1, prepare: 1, render: 1, upload: 1 },
          },
        ],
      }),
    });
  });
  await page.route("**/api/production/daily100", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        job: {
          id: "daily-failed",
          status: "failed",
          targetVideos: 100,
          batchSize: 5,
          maxBatches: 28,
          productionMode: "fast",
          renderQuality: "draft",
          scanFirst: true,
          producedCount: 0,
          readyToPostCount: 0,
          currentBatch: 1,
          queueDepths: {
            source: 0,
            script: 0,
            prepare: 0,
            render: 0,
            upload: 0,
          },
          recentEvents: [],
          lastMessage: "No ready-to-render script passed quality gate.",
        },
      }),
    });
  });

  await page.goto("/production");
  const failedPanel = page.locator("div").filter({ hasText: "Daily100 run failed" }).first();
  await expect(failedPanel).toBeVisible();
  await expect(failedPanel).toContainText("No ready-to-render script passed quality gate.");
  await expect(page.getByRole("button", { name: "Start Daily100", exact: true })).toBeEnabled();
});

test("production console explains legacy fallback runner without blocking start", async ({ page }) => {
  await page.route("**/api/production/workers", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ count: 0, runtime: "json-fallback", workers: [] }),
    });
  });
  await page.route("**/api/production/daily100", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ job: null }),
    });
  });

  await page.goto("/production");
  await expect(page.getByText("Legacy Daily100 runner active")).toBeVisible();
  await expect(page.getByText("web-process fallback runner")).toBeVisible();
  await expect(page.getByText("A production worker heartbeat will not appear in this mode.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Daily100", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Start production worker" })).toHaveCount(0);
});

test("production console disables render pause in legacy fallback mode", async ({ page }) => {
  await page.route("**/api/production/workers", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ count: 0, runtime: "json-fallback", workers: [] }),
    });
  });
  await page.route("**/api/production/daily100", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        job: {
          id: "legacy-running",
          status: "running",
          targetVideos: 100,
          batchSize: 5,
          maxBatches: 28,
          productionMode: "fast",
          renderQuality: "draft",
          scanFirst: true,
          producedCount: 0,
          readyToPostCount: 0,
          currentBatch: 1,
          queueDepths: {
            source: 1,
            script: 0,
            prepare: 0,
            render: 0,
            upload: 0,
          },
          renderPaused: false,
          recentEvents: [],
          lastMessage: "Legacy runner is active.",
        },
      }),
    });
  });

  await page.goto("/production");
  await expect(page.getByText("Legacy Daily100 runner active")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause render" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Pause render" })).toHaveAttribute(
    "title",
    "Pause and resume render require the sqlite production worker runtime.",
  );
  await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
});

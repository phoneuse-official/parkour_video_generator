import { expect, test } from "@playwright/test";

test("production console exposes scale controls", async ({ page }) => {
  let started = false;
  await page.route("**/api/production/daily100", async (route) => {
    if (route.request().method() === "POST") {
      started = true;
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
  await expect(page.getByRole("heading", { name: "Daily100" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workers" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Queue", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Daily100" })).toBeEnabled();

  await page.getByRole("button", { name: "Start Daily100" }).click();
  await expect(page.getByText("Daily100 queued for test.")).toBeVisible();
  await expect(page.getByText("1").first()).toBeVisible();
});

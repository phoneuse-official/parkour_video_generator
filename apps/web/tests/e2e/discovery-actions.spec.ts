import { expect, test } from "@playwright/test";

test("ideas page is an inbox that feeds Create", async ({ page }) => {
  await page.route("**/api/discovery/queue?**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        entries: [
          {
            candidate: {
              id: "idea-1",
              platform: "reddit",
              nativeId: "r-1",
              url: "https://reddit.com/r/cscareerquestions/comments/idea",
              authorHandle: "u/test",
              authorDisplayName: "Test User",
              postedAt: "2026-05-28T00:00:00.000Z",
              fetchedAt: "2026-05-28T00:00:00.000Z",
              title: "Interview panic is getting worse",
              text: "Candidates freeze when they need to explain tradeoffs live.",
              metrics: {
                likes: null,
                comments: 42,
                shares: null,
                reposts: null,
                upvotes: 220,
                upvoteRatio: 0.93,
                views: null,
              },
              sourceContext: { subreddit: "cscareerquestions" },
              flags: {},
            },
            scores: {
              engagementVelocity: 82,
              hookQuality: 76,
              topicFit: { interviewcoder: 90, cluely: 40, luel: 20, kled: 10 },
              bridgeable: { interviewcoder: 88, cluely: 45, luel: 20, kled: 10 },
              compositeScore: { interviewcoder: 86, cluely: 42, luel: 20, kled: 10 },
              reasons: {
                interviewcoder: "Strong fit for live coding interview pressure.",
                cluely: "",
                luel: "",
                kled: "",
              },
            },
            statusByCompany: {
              interviewcoder: "new",
              cluely: "new",
              luel: "new",
              kled: "new",
            },
            scoredAt: "2026-05-28T00:00:00.000Z",
            updatedAt: "2026-05-28T00:00:00.000Z",
          },
        ],
        total: 1,
        outputDir: "/tmp/ideas",
      }),
    });
  });

  await page.goto("/discovery");
  await expect(page.getByRole("heading", { name: "Ideas" })).toBeVisible();
  await expect(page.getByText("Idea inbox")).toBeVisible();
  await expect(page.getByText("Interview panic is getting worse")).toBeVisible();
  await expect(page.getByText("Strong fit for live coding interview pressure.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Use in Create/i })).toHaveAttribute(
    "href",
    /\/create\?seed=idea&text=/,
  );
  await expect(page.getByRole("button", { name: /Auto dry run/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Generate scripts/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Add to Production/i })).toHaveCount(0);
});

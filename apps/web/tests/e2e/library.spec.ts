import { expect, test } from "@playwright/test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

test("library page uses production language", async ({ page }) => {
  await page.goto("/projects");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Renders" })).toBeVisible();
  await expect(page.getByText(/No draft projects/i)).toHaveCount(0);
});

test("library can show saved projects", async ({ page, request }) => {
  const title = `Project from test ${Date.now()}`;
  const response = await request.post("/api/projects", {
    data: { title, sourceKind: "topic", text: "test topic" },
  });
  expect(response.ok()).toBeTruthy();
  await expect
    .poll(async () => {
      const projectsResponse = await request.get("/api/projects");
      const payload = (await projectsResponse.json()) as {
        projects?: Array<{ title?: string }>;
      };
      return payload.projects?.some((project) => project.title === title) ?? false;
    })
    .toBe(true);
  await page.goto("/projects");
  await expect(page.getByText(title)).toBeVisible();
});

test("library renders can be previewed and marked as best", async ({ page }) => {
  const renderName = `e2e-library-${Date.now()}.mp4`;
  const renderDir = path.join(process.cwd(), "apps", "web", "public", "generated", "renders");
  const renderPath = path.join(renderDir, renderName);
  await mkdir(renderDir, { recursive: true });
  await writeFile(renderPath, Buffer.from("not-a-real-mp4"));

  try {
    await page.goto("/projects");
    const card = page.locator("article").filter({ hasText: renderName }).first();
    await expect(card).toBeVisible();
    await expect(card.getByText("ready to review")).toBeVisible();
    await expect(card.getByText("quality pending")).toHaveCount(0);
    await card.getByRole("button", { name: "Preview" }).click();
    const dialog = page.getByRole("dialog", { name: /Preview render/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("video")).toHaveAttribute("src", new RegExp(renderName));
    await dialog.getByRole("button", { name: /Close/i }).click();
    await card.getByRole("button", { name: /Mark best/i }).click();
    await expect(card.getByText("best variant")).toBeVisible();
  } finally {
    await rm(renderPath, { force: true });
  }
});

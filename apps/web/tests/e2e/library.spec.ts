import { expect, test } from "@playwright/test";

test("library page uses production language", async ({ page }) => {
  await page.goto("/projects");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Renders" })).toBeVisible();
});

test("library can show draft projects", async ({ page, request }) => {
  const title = `Draft from test ${Date.now()}`;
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

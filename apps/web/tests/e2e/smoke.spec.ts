import { expect, test } from "@playwright/test";

const routes = ["/", "/search", "/studio", "/remix", "/discovery", "/projects"];

for (const route of routes) {
  test(`loads ${route}`, async ({ request }) => {
    const response = await request.get(route);
    const body = await response.text();

    expect(response.status(), `${route} status`).toBe(200);
    expect(body).toContain("<html");
  });
}

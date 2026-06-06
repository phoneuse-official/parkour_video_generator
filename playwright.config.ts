import { existsSync } from "node:fs";
import { chromium, defineConfig } from "@playwright/test";

const port = process.env.PLAYWRIGHT_PORT ?? "3107";
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`;
const localChromePaths = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];
const browserChannel =
  process.env.PLAYWRIGHT_BROWSER_CHANNEL ||
  (!existsSync(chromium.executablePath()) && localChromePaths.some((path) => existsSync(path))
    ? "chrome"
    : undefined);

export default defineConfig({
  testDir: "apps/web/tests/e2e",
  timeout: 30_000,
  use: {
    baseURL,
    ...(browserChannel ? { channel: browserChannel } : {}),
  },
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: `pnpm --filter @parkourforge/web exec next dev --webpack -H 127.0.0.1 -p ${port}`,
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});

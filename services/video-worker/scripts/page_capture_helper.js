const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

async function main() {
  const [url, deviceName, waitMsRaw, targetPath, modeRaw] = process.argv.slice(2);
  if (!url || !targetPath) {
    throw new Error("Usage: node page_capture_helper.js <url> <deviceName> <waitMs> <targetPath> [mode]");
  }

  const waitMs = Number(waitMsRaw || "1500");
  const mode = String(modeRaw || "screenshot").trim().toLowerCase();
  const browser = await chromium.launch({ headless: true });
  const device = devices[deviceName] || {};
  const context = await browser.newContext({
    viewport: device.viewport || { width: 1440, height: 960 },
    userAgent: device.userAgent,
    isMobile: device.isMobile,
    hasTouch: device.hasTouch,
    deviceScaleFactor: device.deviceScaleFactor,
  });

  try {
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(waitMs);
    const metrics = await page.evaluate(() => {
      const visible = (el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== "hidden" && style.display !== "none" && rect.width > 24 && rect.height > 18;
      };
      const countVisible = (selector) => Array.from(document.querySelectorAll(selector)).filter(visible).length;
      const bodyText = String(document.body?.innerText || "");
      return {
        textLength: bodyText.trim().length,
        textLines: bodyText.split("\n").map((line) => line.trim()).filter(Boolean).length,
        imageCount: countVisible("img, svg, video, canvas"),
        linkCount: countVisible("a"),
        buttonCount: countVisible("button, [role='button']"),
      };
    });
    if (mode === "clip-frames") {
      fs.mkdirSync(targetPath, { recursive: true });
      const frameCount = 36;
      const viewport = page.viewportSize() || { width: 1440, height: 960 };
      const maxScroll = await page.evaluate(() => {
        const root = document.scrollingElement || document.documentElement || document.body;
        return Math.max(0, (root?.scrollHeight || 0) - window.innerHeight);
      });
      const ease = (t) => 1 - Math.pow(1 - t, 2);
      for (let index = 0; index < frameCount; index += 1) {
        const progress = frameCount <= 1 ? 1 : index / (frameCount - 1);
        const y = Math.round(maxScroll * ease(progress));
        await page.evaluate((scrollY) => window.scrollTo({ top: scrollY, behavior: "instant" }), y);
        await page.waitForTimeout(90);
        const framePath = path.join(targetPath, `frame_${String(index + 1).padStart(4, "0")}.png`);
        await page.screenshot({ path: framePath, fullPage: false });
      }
      process.stdout.write(JSON.stringify({
        ok: true,
        title: await page.title().catch(() => ""),
        finalUrl: page.url(),
        bodyTextSnippet: String(await page.locator("body").innerText().catch(() => "") || "").slice(0, 3000),
        metrics,
        frameCount,
        viewport,
        filename: path.basename(targetPath),
      }));
      return;
    }
    await page.screenshot({ path: targetPath, fullPage: false });
    const title = await page.title().catch(() => "");
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const payload = {
      ok: fs.existsSync(targetPath),
      title,
      finalUrl: page.url(),
      bodyTextSnippet: String(bodyText || "").slice(0, 3000),
      metrics,
      filename: path.basename(targetPath),
    };
    process.stdout.write(JSON.stringify(payload));
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error));
  process.exit(1);
});

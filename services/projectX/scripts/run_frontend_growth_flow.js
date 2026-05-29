const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

async function waitForText(page, selector, pattern, timeout = 180000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const text = await page.locator(selector).innerText().catch(() => "");
    if (pattern.test(text || "")) return text;
    await page.waitForTimeout(1000);
  }
  throw new Error(`Timeout waiting for ${selector} to match ${pattern}`);
}

async function take(page, file) {
  await page.screenshot({ path: file, fullPage: true });
}

async function main() {
  const topic = process.argv[2] || "Why AI coding interviews feel impossible now";
  const baseUrl = process.argv[3] || "http://127.0.0.1:8793";
  const runId = `frontend_run_${Date.now()}`;
  const outDir = path.join(__dirname, "..", "runtime", "front_runs", runId);
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });

  try {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await take(page, path.join(outDir, "01_setup.png"));

    await page.fill("#topicInput", topic);
    await page.click("#generatePlan");
    await waitForText(page, "#scriptStatus", /Generated \d+ scenes/i, 240000);
    await take(page, path.join(outDir, "02_script_generated.png"));

    await page.click('[data-step-link="mediaStep"]');
    await page.waitForTimeout(1000);
    await take(page, path.join(outDir, "03_media_step_before_assets.png"));

    await page.click("#autoSourceAssets");
    await waitForText(page, "#searchStatus", /Imported \d+ topic visuals/i, 240000);
    await page.waitForTimeout(1500);
    await take(page, path.join(outDir, "04_assets_auto_sourced.png"));

    await page.click("#refreshMediaPlan");
    await waitForText(page, "#mediaPlanResults", /Scene 1:/i, 120000);
    await page.waitForTimeout(1500);
    await take(page, path.join(outDir, "05_scene_media_ready.png"));

    const renderRequest = page.waitForResponse((response) => (
      response.url().includes("/api/render/mvp") && response.request().method() === "POST"
    ), { timeout: 600000 });
    await page.evaluate(() => window.__projectXDebug.renderMvp());
    await renderRequest;
    await page.click('[data-step-link="previewStep"]');
    await waitForText(page, "#renderStatus", /Render ready/i, 600000);
    await page.waitForTimeout(2000);
    await take(page, path.join(outDir, "06_render_ready.png"));

    const renderLink = await page.locator("#renderLink").getAttribute("href");
    const renderStatus = await page.locator("#renderStatus").innerText().catch(() => "");
    const scriptStatus = await page.locator("#scriptStatus").innerText().catch(() => "");

    const result = {
      ok: true,
      topic,
      baseUrl,
      runId,
      outDir,
      renderStatus,
      scriptStatus,
      renderLink,
      screenshots: fs.readdirSync(outDir).filter((name) => name.endsWith(".png")).sort(),
    };
    fs.writeFileSync(path.join(outDir, "result.json"), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

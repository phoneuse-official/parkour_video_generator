#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

import { chromium } from "@playwright/test";

const repoRoot = process.cwd();
const userBrollDir = path.join(repoRoot, "apps", "web", "public", "assets", "user-broll");
const sourceProofDir = path.join(userBrollDir, "source-proof");
const manifestPath = path.join(userBrollDir, "manifest.json");
const defaultArchiveRoot = "/Volumes/Mac SSD/ParkourForge/broll";
const archiveRoot = process.env.BROLL_ARCHIVE_DIR || (existsSync("/Volumes/Mac SSD") ? defaultArchiveRoot : path.join(repoRoot, ".local", "broll-archive"));
const sourceArchiveDir = path.join(archiveRoot, "source-proof");

const targets = [
  {
    slug: "levelsfyi-software-engineer-compensation",
    title: "Levels.fyi software engineer compensation page",
    url: "https://www.levels.fyi/t/software-engineer",
    triggers: [
      "levels.fyi",
      "levels fyi",
      "software engineer compensation",
      "salary levels",
      "total compensation",
      "engineer salary",
      "salary data",
      "compensation data",
      "big tech salary",
      "pay band",
    ],
  },
  {
    slug: "levelsfyi-openai-software-engineer",
    title: "Levels.fyi OpenAI software engineer salaries",
    url: "https://www.levels.fyi/companies/openai/salaries/software-engineer",
    triggers: [
      "openai salary",
      "openai compensation",
      "openai software engineer salary",
      "levels.fyi openai",
      "ai engineer salary",
      "senior ai engineer compensation",
    ],
  },
  {
    slug: "levelsfyi-google-software-engineer",
    title: "Levels.fyi Google software engineer salaries",
    url: "https://www.levels.fyi/companies/google/salaries/software-engineer",
    triggers: [
      "google salary",
      "google compensation",
      "google software engineer salary",
      "levels.fyi google",
      "software engineer pay",
      "big tech compensation",
    ],
  },
  {
    slug: "levelsfyi-meta-software-engineer",
    title: "Levels.fyi Meta software engineer salaries",
    url: "https://www.levels.fyi/companies/facebook/salaries/software-engineer",
    triggers: [
      "meta salary",
      "facebook salary",
      "meta compensation",
      "meta software engineer salary",
      "levels.fyi meta",
      "big tech compensation",
    ],
  },
  {
    slug: "github-trending-developer-tools",
    title: "GitHub trending developer repositories",
    url: "https://github.com/trending/typescript?since=weekly",
    triggers: [
      "github repo",
      "github trending",
      "open source repo",
      "developer tools",
      "typescript repo",
      "repository proof",
      "github proof",
      "stars",
    ],
  },
  {
    slug: "github-copilot-feature-page",
    title: "GitHub Copilot product page",
    url: "https://github.com/features/copilot",
    triggers: [
      "github copilot",
      "ai coding assistant",
      "coding assistant",
      "developer ai tool",
      "ai code completion",
      "copilot",
    ],
  },
  {
    slug: "openai-careers-page",
    title: "OpenAI careers page",
    url: "https://openai.com/careers/",
    triggers: [
      "openai careers",
      "openai jobs",
      "ai company hiring",
      "ai lab careers",
      "job posting",
      "career page",
    ],
  },
  {
    slug: "anthropic-careers-page",
    title: "Anthropic careers page",
    url: "https://www.anthropic.com/careers",
    triggers: [
      "anthropic careers",
      "anthropic jobs",
      "ai company hiring",
      "ai lab careers",
      "job posting",
      "career page",
      "claude jobs",
    ],
  },
  {
    slug: "cluely-homepage",
    title: "Cluely product homepage",
    url: "https://cluely.com/",
    triggers: [
      "cluely",
      "cluely app",
      "interview ai assistant",
      "ai meeting assistant",
      "product homepage",
      "ai assistant product",
    ],
  },
  {
    slug: "yc-companies-ai-directory",
    title: "Y Combinator AI company directory",
    url: "https://www.ycombinator.com/companies?tags=Artificial%20Intelligence",
    triggers: [
      "yc ai startups",
      "y combinator ai",
      "startup directory",
      "ai startup",
      "company directory",
      "startup proof",
    ],
  },
  {
    slug: "hacker-news-front-page",
    title: "Hacker News front page",
    url: "https://news.ycombinator.com/",
    triggers: [
      "hacker news",
      "hn discussion",
      "tech post",
      "startup news",
      "developer discussion",
      "source post",
    ],
  },
  {
    slug: "openai-pricing-page",
    title: "OpenAI pricing page",
    url: "https://openai.com/api/pricing/",
    triggers: [
      "openai pricing",
      "api pricing",
      "model pricing",
      "token cost",
      "ai cost",
      "pricing page",
    ],
  },
];

function nowIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function hashValue(value) {
  return createHash("sha1").update(value).digest("hex");
}

function manifestEntry(target, file, index) {
  return {
    file,
    title: target.title,
    triggers: target.triggers,
    avoid: ["meme", "reaction", "panic", "side eye", "cartoon"],
    priority: Math.max(82, 98 - index),
    source: "public source screenshot",
    sourceUrl: target.url,
    autoUse: true,
  };
}

await mkdir(sourceProofDir, { recursive: true });
await mkdir(sourceArchiveDir, { recursive: true });

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.assets = Array.isArray(manifest.assets) ? manifest.assets : [];
const byFile = new Map(manifest.assets.map((asset) => [asset.file, asset]));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 1365, height: 768 },
  deviceScaleFactor: 1,
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36",
});
page.setDefaultNavigationTimeout(25_000);

const captured = [];
for (const [index, target] of targets.entries()) {
  const file = `source-proof/${target.slug}-${hashValue(target.url).slice(0, 8)}.png`;
  const projectPath = path.join(userBrollDir, file);
  const archivePath = path.join(sourceArchiveDir, path.basename(file));

  if (!existsSync(projectPath)) {
    try {
      await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 25_000 });
      await page.waitForTimeout(2500);
      await page.screenshot({
        path: projectPath,
        fullPage: false,
      });
      await copyFile(projectPath, archivePath).catch(() => undefined);
    } catch (error) {
      console.warn(`[proof-source] skipped ${target.url}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
  } else {
    await copyFile(projectPath, archivePath).catch(() => undefined);
  }

  const entry = manifestEntry(target, file, index);
  if (byFile.has(file)) {
    Object.assign(byFile.get(file), entry);
  } else {
    manifest.assets.push(entry);
    byFile.set(file, entry);
  }
  captured.push({ file, title: target.title, url: target.url });
}

await browser.close();

manifest.updatedAt = `${nowIsoDate()}T00:00:00.000Z`;
manifest.instructions = `${manifest.instructions ?? ""} Source-proof screenshots are curated from public pages and mirrored to ${archiveRoot}.`.trim();
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

console.log(JSON.stringify({
  archiveRoot,
  captured,
}, null, 2));

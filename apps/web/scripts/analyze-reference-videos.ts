/**
 * Deconstructs high-performing reference reels with Twelve Labs Pegasus into
 * structured production recipes (hook mechanics, pacing, captions, music/sfx,
 * b-roll density, retention devices) so they can be compared against our own
 * render pipeline defaults.
 *
 * Expects a research directory laid out like research/tech-peter-instagram-30k:
 *   <root>/<account-dir>/metadata/videos-over-30k.json  (code, views, ...)
 *   <root>/<account-dir>/videos/YYYYMMDD_<code>_*.mp4
 *
 * DRY RUN by default (prints the selection). --apply spends one paid Pegasus
 * analyze call per selected video. Per-video results are written to
 * <root>/analysis/twelvelabs/<account>-<code>.json and an aggregate summary
 * to <root>/analysis/twelvelabs/aggregate.json.
 *
 * Usage (react-server condition required):
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/analyze-reference-videos.ts --root "/Volumes/Mac SSD/ParkourForge/research/tech-peter-instagram-30k" \
 *     [--apply] [--top 12] [--per-account 4]
 */
import { mkdir, readFile, readdir, writeFile, stat } from "node:fs/promises";
import path from "node:path";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { analyzeVideoWithTwelveLabs } from "@/lib/_node/twelveLabsClient";
import { isTwelveLabsConfigured } from "@/lib/_node/twelveLabsConfig";
import { buildQaProxyBase64 } from "@/lib/twelveLabsFinalGate";

const RECIPE_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: ["hook", "pacing", "captions", "audio", "broll", "retention", "overall"],
  properties: {
    hook: {
      type: "object",
      required: ["first_2s_visual", "first_2s_spoken", "hook_type", "on_screen_proof_in_3s"],
      properties: {
        first_2s_visual: { type: "string" },
        first_2s_spoken: { type: "string" },
        hook_type: {
          type: "string",
          enum: ["user_pain", "tech_mystery", "comparison_or_stop_paying", "news_or_new_tool", "challenge", "other"],
        },
        on_screen_proof_in_3s: { type: "boolean" },
      },
    },
    pacing: {
      type: "object",
      required: ["estimated_wpm", "visual_changes_per_minute", "dead_air_moments"],
      properties: {
        estimated_wpm: { type: "integer", minimum: 0, maximum: 400 },
        visual_changes_per_minute: { type: "integer", minimum: 0, maximum: 200 },
        dead_air_moments: { type: "integer", minimum: 0, maximum: 50 },
      },
    },
    captions: {
      type: "object",
      required: ["words_per_screen", "highlight_mechanic", "position", "readability"],
      properties: {
        words_per_screen: { type: "integer", minimum: 0, maximum: 30 },
        highlight_mechanic: { type: "string" },
        position: { type: "string" },
        readability: { type: "string", enum: ["excellent", "good", "poor"] },
      },
    },
    audio: {
      type: "object",
      required: ["has_music_bed", "music_character", "music_vs_voice", "sfx_count", "sfx_placement"],
      properties: {
        has_music_bed: { type: "boolean" },
        music_character: { type: "string" },
        music_vs_voice: { type: "string", enum: ["under_voice", "balanced", "overpowering", "no_music"] },
        sfx_count: { type: "integer", minimum: 0, maximum: 100 },
        sfx_placement: { type: "string" },
      },
    },
    broll: {
      type: "object",
      required: ["screen_time_pct", "dominant_types", "proof_density", "reuse_pattern"],
      properties: {
        screen_time_pct: { type: "integer", minimum: 0, maximum: 100 },
        dominant_types: { type: "array", items: { type: "string" } },
        proof_density: { type: "string", enum: ["every_claim_proven", "some_claims_proven", "mostly_decoration"] },
        reuse_pattern: { type: "string" },
      },
    },
    retention: {
      type: "object",
      required: ["devices", "cta_style", "cta_on_screen"],
      properties: {
        devices: { type: "array", items: { type: "string" } },
        cta_style: { type: "string" },
        cta_on_screen: { type: "boolean" },
      },
    },
    overall: {
      type: "object",
      required: ["why_it_works", "weaknesses"],
      properties: {
        why_it_works: { type: "string" },
        weaknesses: { type: "string" },
      },
    },
  },
};

const RECIPE_PROMPT = [
  "You are a short-form video production analyst deconstructing a high-performing tech reel.",
  "Watch and listen carefully, then report the PRODUCTION RECIPE with concrete, measured observations:",
  "1. hook: exactly what is on screen and spoken in the first 2 seconds; classify the hook; is there on-screen proof (real UI/screenshot/terminal/settings) within 3 seconds?",
  "2. pacing: estimate narration words-per-minute; count how often the visible frame meaningfully changes per minute (cuts, new overlays, new b-roll); count moments of dead air or static screen longer than ~2 seconds.",
  "3. captions: typical words shown per caption screen; how key words are highlighted (color/scale/none); where captions sit; readability.",
  "4. audio: is there a background music bed; its character (genre/energy); volume relative to voice; count distinct sound effects; where sfx land (on visual entrances, on key numbers, random).",
  "5. broll: percent of total runtime with b-roll/overlay covering the main visual; dominant types (real UI, terminal, diagram, meme, product page, screen recording); does every factual claim get visual proof; how visuals are reused.",
  "6. retention: list concrete retention devices used (zooms, pattern interrupts, countdowns, lists, before/after, repeated diagram); CTA style and whether the CTA is shown as on-screen text.",
  "7. overall: in 2-3 sentences, why this video retains viewers; and its weaknesses.",
  "Respond with JSON only, matching the provided schema.",
].join("\n");

type SelectedVideo = {
  account: string;
  code: string;
  views: number;
  durationSec: number;
  filePath: string;
};

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function selectVideos(root: string, top: number, perAccount: number): Promise<SelectedVideo[]> {
  const accountDirs = (await readdir(root)).filter(
    (name) => !name.startsWith(".") && name.endsWith("-instagram"),
  );
  const all: SelectedVideo[] = [];
  for (const dir of accountDirs) {
    const metaPath = path.join(root, dir, "metadata", "videos-over-30k.json");
    let entries: Array<{ code?: string; views?: number; duration_sec?: number; account?: string }>;
    try {
      entries = JSON.parse(await readFile(metaPath, "utf8"));
    } catch {
      continue;
    }
    const videoFiles = (await readdir(path.join(root, dir, "videos")).catch(() => []))
      .filter((name) => name.endsWith(".mp4") && !name.startsWith("._"));
    const byCode = new Map<string, string>();
    for (const file of videoFiles) {
      const match = file.match(/^\d{8}_([A-Za-z0-9_-]+)_/);
      if (match) {
        byCode.set(match[1], path.join(root, dir, "videos", file));
      }
    }
    const joined = entries
      .filter((entry) => entry.code && byCode.has(entry.code))
      .map((entry) => ({
        account: entry.account ?? dir,
        code: entry.code as string,
        views: entry.views ?? 0,
        durationSec: entry.duration_sec ?? 0,
        filePath: byCode.get(entry.code as string) as string,
      }))
      .sort((left, right) => right.views - left.views)
      .slice(0, perAccount);
    all.push(...joined);
  }
  return all.sort((left, right) => right.views - left.views).slice(0, top);
}

async function main(): Promise<number> {
  await loadEnvFiles();
  if (!isTwelveLabsConfigured()) {
    console.error("TWELVELABS_API_KEY is not configured in .env/.env.local.");
    return 1;
  }
  const root = argValue("--root")?.replace(/\/+$/, "");
  if (!root) {
    console.error("Required: --root <research directory>");
    return 1;
  }
  const apply = process.argv.includes("--apply");
  const top = Math.max(1, Number.parseInt(argValue("--top") ?? "12", 10) || 12);
  const perAccount = Math.max(1, Number.parseInt(argValue("--per-account") ?? "4", 10) || 4);

  const selected = await selectVideos(root, top, perAccount);
  console.log(`Selected ${selected.length} videos (top ${top}, max ${perAccount}/account):`);
  for (const video of selected) {
    console.log(
      `  ${video.account} ${video.code}  ${video.views.toLocaleString()} views  ${Math.round(video.durationSec)}s`,
    );
  }
  if (!apply) {
    console.log(`Dry run only — re-run with --apply to spend ${selected.length} Pegasus analyze calls.`);
    return 0;
  }

  const outDir = path.join(root, "analysis", "twelvelabs");
  await mkdir(outDir, { recursive: true });
  const results: Array<Record<string, unknown>> = [];
  let failed = 0;
  for (const video of selected) {
    const outPath = path.join(outDir, `${video.account}-${video.code}.json`);
    const cached = await stat(outPath).catch(() => null);
    if (cached) {
      console.log(`cached  ${video.account} ${video.code}`);
      results.push(JSON.parse(await readFile(outPath, "utf8")));
      continue;
    }
    try {
      console.log(`analyzing  ${video.account} ${video.code} (${video.views.toLocaleString()} views)...`);
      const proxy = await buildQaProxyBase64(video.filePath);
      const analysis = await analyzeVideoWithTwelveLabs({
        videoBase64: proxy.base64,
        prompt: RECIPE_PROMPT,
        model: process.env.TWELVELABS_GATE_MODEL?.trim() || "pegasus1.5",
        responseSchema: RECIPE_SCHEMA,
      });
      const record = {
        account: video.account,
        code: video.code,
        views: video.views,
        durationSec: video.durationSec,
        url: `https://www.instagram.com/reel/${video.code}/`,
        recipe: analysis.data,
        analyzedAt: new Date().toISOString(),
      };
      await writeFile(outPath, JSON.stringify(record, null, 2), "utf8");
      results.push(record);
    } catch (error) {
      failed += 1;
      console.error(`  failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await writeFile(path.join(outDir, "aggregate.json"), JSON.stringify(results, null, 2), "utf8");
  console.log(`Done: ${results.length} analyzed (${failed} failed). Output: ${outDir}`);
  return results.length > 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  },
);

/**
 * Watches every curated Dapital library clip once with Twelve Labs Pegasus
 * and writes a per-clip "capability card" (what it shows, which claims it
 * can support, hook strength, proof believability) into the library index:
 *   <library-root>/indexes/twelvelabs-clip-intel.json
 *
 * B-roll selection (dapitalBrollLibrary.scoreClipIntelBoost) consumes this
 * file deterministically at render time — no per-render API calls.
 *
 * Clips shorter than Pegasus's 4s minimum are loop-extended and sub-360px
 * clips are upscaled in the analysis proxy only. Already-analyzed clips are
 * skipped (cache key: clipId + file size). DRY RUN by default; --apply
 * spends one analyze call per pending clip; --limit bounds a run.
 *
 * Usage (react-server condition required):
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/analyze-broll-gallery.ts [--apply] [--limit 60]
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { analyzeVideoWithTwelveLabs } from "@/lib/_node/twelveLabsClient";
import { isTwelveLabsConfigured } from "@/lib/_node/twelveLabsConfig";
import {
  dapitalClipIntelPath,
  listAllDapitalLibraryClips,
  type DapitalClipIntel,
} from "@/lib/dapitalBrollLibrary";

const execFileAsync = promisify(execFile);

const CLIP_INTEL_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: [
    "description",
    "primary_subject",
    "on_screen_text",
    "emotion",
    "energy",
    "best_roles",
    "claims_it_could_support",
    "proof_believability",
    "hook_strength",
    "distraction_risk",
  ],
  properties: {
    description: { type: "string" },
    primary_subject: { type: "string" },
    on_screen_text: { type: "string" },
    emotion: { type: "string" },
    energy: { type: "string", enum: ["low", "medium", "high"] },
    best_roles: {
      type: "array",
      items: {
        type: "string",
        enum: ["hook_attention", "claim_evidence", "contrast_reaction", "product_demo", "cta_moment"],
      },
    },
    claims_it_could_support: { type: "array", items: { type: "string" } },
    proof_believability: { type: "string", enum: ["high", "medium", "low"] },
    hook_strength: { type: "integer", minimum: 0, maximum: 100 },
    distraction_risk: { type: "string", enum: ["low", "medium", "high"] },
  },
};

const CLIP_INTEL_PROMPT = [
  "You are cataloging a short B-roll clip for a crypto/trading short-video brand called Dapital.",
  "Videos are built as: hook (first 3s must stop the scroll) -> claims with visual evidence -> product reveal -> CTA.",
  "Watch the clip and report:",
  "- description: one dense sentence of exactly what happens on screen.",
  "- primary_subject: the main visible subject (e.g. 'trading app UI', 'Jerome Powell at podium', 'cartoon character panicking', 'stock chart crashing').",
  "- on_screen_text: any readable text, verbatim; empty string if none.",
  "- emotion: the dominant emotional tone (e.g. panic, triumph, confusion, authority, neutral).",
  "- energy: visual energy level.",
  "- best_roles: EVERY role this clip can credibly play. hook_attention = grabs attention cold in the first 3 seconds; claim_evidence = can visually back a factual claim (real UI, real chart, real person, real event); contrast_reaction = punctuates a reversal or joke; product_demo = shows the Dapital product itself; cta_moment = fits a call-to-action ending.",
  "- claims_it_could_support: 3-6 short claim phrases this clip could visually PROVE or strongly illustrate (e.g. 'markets move before news reaches English', 'traders panic during a crash', 'the app ranks traders by performance'). Be conservative: only claims a skeptical viewer would accept this visual as support for.",
  "- proof_believability: how believable this clip is as EVIDENCE (real screen recordings and real footage = high; stock footage = medium; cartoons/memes = low).",
  "- hook_strength: 0-100, how likely this clip stops a fast scroller in the first 2 seconds.",
  "- distraction_risk: how likely this clip distracts from narration instead of supporting it.",
  "Respond with JSON only, matching the provided schema.",
].join("\n");

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function probe(filePath: string): Promise<{ durationSec: number; minEdgePx: number }> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height:format=duration",
      "-of", "json",
      filePath,
    ]);
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ width?: number; height?: number }>;
      format?: { duration?: string };
    };
    const width = parsed.streams?.[0]?.width ?? 0;
    const height = parsed.streams?.[0]?.height ?? 0;
    return {
      durationSec: Number.parseFloat(parsed.format?.duration ?? "0") || 0,
      minEdgePx: Math.min(width, height),
    };
  } catch {
    return { durationSec: 0, minEdgePx: 0 };
  }
}

/** Builds an analyzable proxy: >=4.5s (loop), >=360px min edge, small file. */
async function buildAnalysisProxy(
  sourcePath: string,
  info: { durationSec: number; minEdgePx: number },
  outPath: string,
): Promise<void> {
  const loops = info.durationSec > 0 && info.durationSec < 4.5
    ? Math.ceil(4.5 / info.durationSec)
    : 1;
  const scale = info.minEdgePx > 0 && info.minEdgePx < 360
    ? "scale='if(gt(iw,ih),-2,360)':'if(gt(iw,ih),360,-2)'"
    : "scale=-2:'min(960,ih)'";
  await execFileAsync(
    "ffmpeg",
    [
      "-y",
      ...(loops > 1 ? ["-stream_loop", String(loops)] : []),
      "-i", sourcePath,
      "-vf", scale,
      "-r", "24",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "30",
      "-pix_fmt", "yuv420p",
      "-an",
      "-t", "60",
      "-movflags", "+faststart",
      outPath,
    ],
    { timeout: 180_000 },
  );
}

type IntelFile = {
  version: string;
  clips: Record<string, DapitalClipIntel & { sizeBytes?: number; analyzedAt?: string }>;
};

async function main(): Promise<number> {
  await loadEnvFiles();
  if (!isTwelveLabsConfigured()) {
    console.error("TWELVELABS_API_KEY is not configured in .env/.env.local.");
    return 1;
  }
  const apply = process.argv.includes("--apply");
  const limit = Math.max(1, Number.parseInt(argValue("--limit") ?? "60", 10) || 60);

  const intelPath = dapitalClipIntelPath();
  let intel: IntelFile = { version: "1.0", clips: {} };
  try {
    intel = JSON.parse(await readFile(intelPath, "utf8")) as IntelFile;
  } catch {
  }

  const clips = await listAllDapitalLibraryClips();
  const seen = new Set<string>();
  const pending: Array<{ clipId: string; absolutePath: string; sizeBytes: number }> = [];
  let skippedMissing = 0;
  let skippedNonVideo = 0;
  for (const clip of clips) {
    if (seen.has(clip.clipId)) continue;
    seen.add(clip.clipId);
    if (!/\.(mp4|mov|webm)$/i.test(clip.absolutePath)) {
      skippedNonVideo += 1;
      continue;
    }
    const fileStats = await stat(clip.absolutePath).catch(() => null);
    if (!fileStats) {
      skippedMissing += 1;
      continue;
    }
    const existing = intel.clips[clip.clipId];
    if (existing && existing.sizeBytes === fileStats.size) {
      continue;
    }
    pending.push({ clipId: clip.clipId, absolutePath: clip.absolutePath, sizeBytes: fileStats.size });
  }

  const batch = pending.slice(0, limit);
  console.log(
    `Library: ${seen.size} unique clips, ${Object.keys(intel.clips).length} already analyzed, ` +
      `${pending.length} pending (${skippedNonVideo} non-video, ${skippedMissing} missing). This run: ${batch.length}.`,
  );
  if (!apply) {
    for (const item of batch.slice(0, 15)) {
      console.log(`  would analyze ${item.clipId}`);
    }
    console.log("Dry run only — re-run with --apply to analyze.");
    return 0;
  }

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "broll-intel-"));
  let done = 0;
  let failed = 0;
  try {
    for (const item of batch) {
      try {
        const info = await probe(item.absolutePath);
        const proxyPath = path.join(tempDir, `${item.clipId}.mp4`);
        await buildAnalysisProxy(item.absolutePath, info, proxyPath);
        const bytes = await readFile(proxyPath);
        const result = await analyzeVideoWithTwelveLabs({
          videoBase64: bytes.toString("base64"),
          prompt: CLIP_INTEL_PROMPT,
          model: process.env.TWELVELABS_GATE_MODEL?.trim() || "pegasus1.5",
          responseSchema: CLIP_INTEL_SCHEMA,
        });
        const raw = result.data as Record<string, unknown>;
        intel.clips[item.clipId] = {
          description: String(raw.description ?? ""),
          primarySubject: String(raw.primary_subject ?? ""),
          onScreenText: String(raw.on_screen_text ?? ""),
          emotion: String(raw.emotion ?? ""),
          energy: (["low", "medium", "high"].includes(String(raw.energy)) ? raw.energy : "medium") as DapitalClipIntel["energy"],
          bestRoles: Array.isArray(raw.best_roles) ? raw.best_roles.map(String) : [],
          claimsItCouldSupport: Array.isArray(raw.claims_it_could_support)
            ? raw.claims_it_could_support.map(String)
            : [],
          proofBelievability: (["high", "medium", "low"].includes(String(raw.proof_believability))
            ? raw.proof_believability
            : "low") as DapitalClipIntel["proofBelievability"],
          hookStrength: Math.max(0, Math.min(100, Number.parseInt(String(raw.hook_strength), 10) || 0)),
          distractionRisk: (["low", "medium", "high"].includes(String(raw.distraction_risk))
            ? raw.distraction_risk
            : "medium") as DapitalClipIntel["distractionRisk"],
          sizeBytes: item.sizeBytes,
          analyzedAt: new Date().toISOString(),
        };
        await mkdir(path.dirname(intelPath), { recursive: true });
        const tempIntel = `${intelPath}.${process.pid}.tmp`;
        await writeFile(tempIntel, JSON.stringify(intel, null, 2), "utf8");
        await rename(tempIntel, intelPath);
        done += 1;
        console.log(`  ${item.clipId}: ${String(raw.primary_subject ?? "").slice(0, 60)} | roles=${(intel.clips[item.clipId].bestRoles).join(",")}`);
      } catch (error) {
        failed += 1;
        console.error(`  ${item.clipId}: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`);
      }
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
  console.log(`Done: ${done} analyzed, ${failed} failed, ${pending.length - batch.length} remaining. Index: ${intelPath}`);
  return done > 0 || pending.length === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  },
);

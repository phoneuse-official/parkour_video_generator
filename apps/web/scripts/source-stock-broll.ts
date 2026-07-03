/**
 * Sources rights-safe stock B-roll from the Pexels Videos API for the Dapital
 * library, following the established mixkit precedent: downloads land under
 * <library-root>/clips/dapital/stock_intake_v01/ and entries are appended to
 * manifests/dapital-stock-intake-v01.yaml (Pexels license permits free
 * commercial use without attribution).
 *
 * Intake slots are conservative (concept_visual only). After running
 * analyze-broll-gallery to produce capability cards, re-run this script with
 * --promote to add hook_graphic slots + hook_eligible to clips whose measured
 * hookStrength >= 70 with low/medium distraction risk.
 *
 * DRY RUN by default; --apply downloads and writes the manifest.
 *
 * Usage (react-server condition required):
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/source-stock-broll.ts [--apply] [--limit 40] [--per-query 4] [--promote]
 */
import { createWriteStream, existsSync } from "node:fs";
import { appendFile, mkdir, readFile, stat, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { loadBrandPlaybook } from "@/lib/brandPlaybook";
import {
  dapitalBrollLibraryRoot,
  dapitalClipIntelPath,
  type DapitalClipIntel,
} from "@/lib/dapitalBrollLibrary";

const execFileAsync = promisify(execFile);

const INTAKE_GROUP = "stock_intake_v01";
const MIN_SEC = 4.2;
const MAX_SEC = 40;

/** Widened to plain strings so playbook-onboarded company ids flow through
 * without code changes. */
type IntakeCompany = string;

function intakeCompany(): IntakeCompany {
  const raw = argValue("--company")?.trim();
  if (!raw) {
    return "dapital";
  }
  // Any playbook company is a valid intake target; "cluely" stays valid even
  // without a playbook for backwards compatibility.
  return raw === "cluely" || raw === "dapital" || loadBrandPlaybook(raw) ? raw : "dapital";
}

/** Playbook stock-intake queries win; the built-in lists below remain the
 * fallback for companies without a playbook stockIntake section. */
function intakeQueriesFor(company: IntakeCompany): Array<{ query: string; tags: string[] }> {
  const playbookQueries = loadBrandPlaybook(company)?.stockIntake?.queries;
  if (playbookQueries?.length) {
    return playbookQueries;
  }
  return company === "cluely" ? CLUELY_QUERIES : QUERIES;
}

function manifestRelFor(company: IntakeCompany): string {
  return `manifests/${company}-stock-intake-v01.yaml`;
}

function clipsRelFor(company: IntakeCompany): string {
  return `clips/${company}/${INTAKE_GROUP}`;
}

/** Cluely: AI meeting/interview copilot — pressure moments on calls. */
const CLUELY_QUERIES: Array<{ query: string; tags: string[] }> = [
  { query: "nervous job interview video call laptop", tags: ["interview", "pressure", "video_call"] },
  { query: "video conference meeting screen laptop", tags: ["meeting", "video_call", "screen"] },
  { query: "man stressed at laptop headphones", tags: ["pressure", "call", "stress"] },
  { query: "sales call headset office talking", tags: ["sales_call", "headset"] },
  { query: "typing laptop late night focused", tags: ["late_night", "focus", "laptop"] },
  { query: "job interview handshake office", tags: ["interview", "office"] },
  { query: "resume review documents desk", tags: ["resume", "career"] },
  { query: "email offer letter laptop screen", tags: ["offer", "email", "career"] },
  { query: "confident presentation screen share meeting", tags: ["screen_share", "confidence", "meeting"] },
  { query: "relieved happy man laptop celebration", tags: ["relief", "win", "reaction"] },
  { query: "sweating nervous man closeup", tags: ["pressure", "stress", "reaction"] },
  { query: "coding programmer screen closeup", tags: ["coding", "technical_interview"] },
];

/** Dapital-tuned search topics: hook energy + claim/concept coverage. */
const QUERIES: Array<{ query: string; tags: string[] }> = [
  { query: "stock market chart crash red", tags: ["stock_chart", "market_move", "crash"] },
  { query: "candlestick trading chart closeup", tags: ["stock_chart", "market_graphic"] },
  { query: "trading floor traders screens", tags: ["trading_floor", "market_context"] },
  { query: "cryptocurrency bitcoin coins", tags: ["crypto", "market_context"] },
  { query: "shocked man looking at phone night", tags: ["reaction", "phone", "trading_stress"] },
  { query: "typing smartphone dark room", tags: ["phone", "late_night", "timeline"] },
  { query: "seoul city night street neon", tags: ["korea", "asia_city", "global_signal"] },
  { query: "tokyo crowd crossing timelapse", tags: ["asia_city", "global_signal"] },
  { query: "world map global network connections", tags: ["global_signal", "language_arbitrage"] },
  { query: "breaking news phone notification", tags: ["news", "signal", "timeline_late"] },
  { query: "hourglass sand time running out", tags: ["time_lag", "timeline_late"] },
  { query: "counting money cash hundred dollar", tags: ["money", "profit"] },
  { query: "rocket launch night sky", tags: ["pump", "hook_metaphor"] },
  { query: "server room data center lights", tags: ["data", "signal_infrastructure"] },
];

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

type PexelsVideo = {
  id: number;
  duration: number;
  width: number;
  height: number;
  url: string;
  user?: { name?: string };
  video_files: Array<{ link: string; width?: number; height?: number; file_type?: string }>;
};

async function searchPexels(query: string, perPage: number, apiKey: string): Promise<PexelsVideo[]> {
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=${perPage}&size=medium`;
  const response = await fetch(url, { headers: { Authorization: apiKey } });
  if (!response.ok) {
    throw new Error(`Pexels search failed (${response.status}) for "${query}"`);
  }
  const payload = (await response.json()) as { videos?: PexelsVideo[] };
  return payload.videos ?? [];
}

function pickFile(video: PexelsVideo): { link: string; width: number; height: number } | null {
  const mp4s = video.video_files
    .filter((file) => (file.file_type ?? "").includes("mp4") && (file.height ?? 0) >= 540)
    .sort((left, right) => (left.height ?? 0) - (right.height ?? 0));
  // Smallest file that is at least 540p keeps downloads and re-encodes light.
  const chosen = mp4s.find((file) => (file.height ?? 0) >= 720) ?? mp4s[mp4s.length - 1];
  return chosen ? { link: chosen.link, width: chosen.width ?? 0, height: chosen.height ?? 0 } : null;
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

function manifestEntry(params: {
  clipId: string;
  localPath: string;
  sourceUrl: string;
  creator: string;
  durationSec: number;
  width: number;
  height: number;
  query: string;
  tags: string[];
}): string {
  return [
    `- clip_id: ${params.clipId}`,
    `  local_path: ${params.localPath}`,
    `  source_url: ${params.sourceUrl}`,
    `  creator_handle: pexels:${slugify(params.creator || "unknown")}`,
    `  rights_status: stock_free_license`,
    `  allowed_use: production`,
    `  slot_types:`,
    `  - concept_visual`,
    `  group: ${INTAKE_GROUP}`,
    `  duration_sec: ${params.durationSec.toFixed(2)}`,
    `  width: ${params.width}`,
    `  height: ${params.height}`,
    `  summary: pexels stock footage for "${params.query}"`,
    `  asset_intents:`,
    `  - source_video`,
    `  semantic_tags:`,
    ...params.tags.map((tag) => `  - ${tag}`),
    "",
  ].join("\n");
}

async function probeDurationSec(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath,
    ]);
    return Number.parseFloat(stdout.trim()) || 0;
  } catch {
    return 0;
  }
}

/** Adds hook_graphic slot + hook_eligible to intake clips with measured hook strength. */
async function promoteHooks(manifestPath: string): Promise<number> {
  const intelRaw = JSON.parse(await readFile(dapitalClipIntelPath(), "utf8")) as {
    clips?: Record<string, DapitalClipIntel>;
  };
  const intel = intelRaw.clips ?? {};
  const manifest = await readFile(manifestPath, "utf8");
  const blocks = manifest.split(/(?=^- clip_id:)/m);
  let promoted = 0;
  const updated = blocks.map((block) => {
    const clipId = /^- clip_id:\s*(\S+)/m.exec(block)?.[1];
    if (!clipId) return block;
    const card = intel[clipId];
    if (!card) return block;
    if (block.includes("hook_eligible: true")) return block;
    const strongHook = card.hookStrength >= 70 && card.distractionRisk !== "high";
    if (!strongHook) return block;
    promoted += 1;
    return block
      .replace("  slot_types:\n  - concept_visual", "  slot_types:\n  - concept_visual\n  - hook_graphic")
      .replace(`  group: ${INTAKE_GROUP}`, `  hook_eligible: true\n  group: ${INTAKE_GROUP}`);
  });
  const tempPath = `${manifestPath}.${process.pid}.tmp`;
  await writeFile(tempPath, updated.join(""), "utf8");
  await rename(tempPath, manifestPath);
  return promoted;
}

async function main(): Promise<number> {
  await loadEnvFiles();
  const root = dapitalBrollLibraryRoot();
  const company = intakeCompany();
  const manifestPath = path.join(root, manifestRelFor(company));

  if (process.argv.includes("--promote")) {
    const promoted = await promoteHooks(manifestPath);
    console.log(`Promoted ${promoted} intake clips to hook_graphic based on capability cards.`);
    return 0;
  }

  const apiKey = process.env.PEXELS_API_KEY?.trim();
  if (!apiKey) {
    console.error("PEXELS_API_KEY is not configured in .env/.env.local.");
    return 1;
  }
  const apply = process.argv.includes("--apply");
  const limit = Math.max(1, Number.parseInt(argValue("--limit") ?? "40", 10) || 40);
  const perQuery = Math.max(1, Number.parseInt(argValue("--per-query") ?? "4", 10) || 4);

  const existingManifest = existsSync(manifestPath) ? await readFile(manifestPath, "utf8") : "";
  const clipsDir = path.join(root, clipsRelFor(company));
  let planned = 0;
  let downloaded = 0;
  let skipped = 0;
  const manifestAdditions: string[] = [];

  for (const topic of intakeQueriesFor(company)) {
    if (planned >= limit) break;
    let videos: PexelsVideo[];
    try {
      videos = await searchPexels(topic.query, perQuery * 3, apiKey);
    } catch (error) {
      console.error(`  search failed: ${topic.query}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    let taken = 0;
    for (const video of videos) {
      if (planned >= limit || taken >= perQuery) break;
      if (video.duration < MIN_SEC || video.duration > MAX_SEC) continue;
      const clipId = `${company}_pexels_${video.id}`;
      if (existingManifest.includes(`clip_id: ${clipId}`)) {
        skipped += 1;
        continue;
      }
      const file = pickFile(video);
      if (!file) continue;
      const filename = `pexels-${video.id}-${slugify(topic.query)}.mp4`;
      const localRel = `${clipsRelFor(company)}/${filename}`;
      const localAbs = path.join(root, localRel);
      planned += 1;
      taken += 1;
      console.log(
        `${apply ? "downloading" : "would download"} ${clipId} (${Math.round(video.duration)}s ${video.width}x${video.height}) "${topic.query}"`,
      );
      if (!apply) continue;
      try {
        await mkdir(clipsDir, { recursive: true });
        const response = await fetch(file.link);
        if (!response.ok || !response.body) {
          throw new Error(`download HTTP ${response.status}`);
        }
        await pipeline(Readable.fromWeb(response.body as never), createWriteStream(localAbs));
        const fileStats = await stat(localAbs);
        if (fileStats.size < 100_000) {
          throw new Error("downloaded file suspiciously small");
        }
        const durationSec = (await probeDurationSec(localAbs)) || video.duration;
        manifestAdditions.push(
          manifestEntry({
            clipId,
            localPath: localRel,
            sourceUrl: video.url,
            creator: video.user?.name ?? "unknown",
            durationSec,
            width: video.width,
            height: video.height,
            query: topic.query,
            tags: topic.tags,
          }),
        );
        downloaded += 1;
      } catch (error) {
        console.error(`  ${clipId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  if (apply && manifestAdditions.length > 0) {
    if (!existingManifest) {
      await mkdir(path.dirname(manifestPath), { recursive: true });
      await writeFile(
        manifestPath,
        `# Rights-safe stock intake (Pexels free license). Generated by scripts/source-stock-broll.ts.\n` +
          `version: "0.1"\nbrand_id: ${company}\ncollection_id: ${company}-stock-intake-v01\nclips:\n`,
        "utf8",
      );
    }
    await appendFile(manifestPath, manifestAdditions.join(""), "utf8");
  }

  console.log(
    `${apply ? "Downloaded" : "Planned"}: ${apply ? downloaded : planned} clips (${skipped} already in manifest). Manifest: ${manifestPath}`,
  );
  if (apply) {
    console.log("Next: analyze-broll-gallery --apply, then source-stock-broll --promote, then sync-twelvelabs-broll-index --apply.");
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  },
);

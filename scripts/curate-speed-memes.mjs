#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { loadRootEnvFiles } from "./dev-node-utils.mjs";

const repoRoot = process.cwd();
const reactionsDir = path.join(repoRoot, "apps", "web", "public", "assets", "reactions");
const manifestPath = path.join(reactionsDir, "manifest.json");
const defaultArchiveRoot = "/Volumes/Mac SSD/ParkourForge/broll";
const archiveRoot = process.env.BROLL_ARCHIVE_DIR || (existsSync("/Volumes/Mac SSD") ? defaultArchiveRoot : path.join(repoRoot, ".local", "broll-archive"));
const tempDir = path.join(archiveRoot, "speed-meme-candidates");
const selectedArchiveDir = path.join(archiveRoot, "speed-meme-selected");
const rootEnv = loadRootEnvFiles(repoRoot);

const targetCount = Number(process.argv[2] ?? 12);
const queries = [
  "ishowspeed reaction meme",
  "i show speed reaction",
  "ishowspeed shocked reaction",
  "ishowspeed confused reaction",
  "ishowspeed funny reaction",
  "ishowspeed screaming reaction",
  "ishowspeed laugh reaction",
  "ishowspeed side eye",
  "speed streamer reaction",
  "speed streamer meme",
  "speed twitch streamer reaction",
  "speed youtube streamer reaction",
  "speed headphones reaction",
  "speed gaming reaction",
  "speed meme reaction",
  "speed funny face reaction",
];

function envValue(name) {
  return process.env[name] || rootEnv[name] || "";
}

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 76) || "speed-meme";
}

function hashBuffer(buffer) {
  return createHash("sha1").update(buffer).digest("hex");
}

async function existingHashes() {
  const hashes = new Set();
  for (const file of await readdir(reactionsDir)) {
    if (!/\.(gif|mp4|png|jpg|jpeg|webp)$/i.test(file)) continue;
    hashes.add(hashBuffer(await readFile(path.join(reactionsDir, file))));
  }
  return hashes;
}

async function searchGiphy(query, limit) {
  const apiKey = envValue("GIPHY_API_KEY");
  if (!apiKey) return [];
  const url = new URL("https://api.giphy.com/v1/gifs/search");
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("rating", "pg");
  const response = await fetch(url);
  if (!response.ok) {
    console.warn(`[speed-meme] Giphy failed ${response.status} for ${query}`);
    return [];
  }
  const payload = await response.json();
  return (payload.data ?? []).flatMap((item) => {
    const original = item.images?.original;
    const preview = item.images?.preview;
    const mp4Url = original?.mp4 || preview?.mp4;
    const gifUrl = original?.url;
    if (!mp4Url && !gifUrl) return [];
    return [{
      provider: "giphy",
      id: item.id || hashBuffer(Buffer.from(`${query}:${item.title ?? ""}`)).slice(0, 10),
      query,
      title: item.title?.trim() || query,
      mediaUrl: mp4Url || gifUrl,
      sourceUrl: gifUrl || mp4Url,
      width: Number(original?.width ?? 0),
      height: Number(original?.height ?? 0),
    }];
  });
}

async function searchKlipy(query, limit) {
  const apiKey = envValue("KLIPY_API_KEY");
  if (!apiKey) return [];
  const url = new URL(`https://api.klipy.com/api/v1/${apiKey}/gifs/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("per_page", String(limit));
  url.searchParams.set("rating", "pg");
  url.searchParams.set("locale", "en");
  const response = await fetch(url);
  if (!response.ok) {
    console.warn(`[speed-meme] Klipy failed ${response.status} for ${query}`);
    return [];
  }
  const payload = await response.json();
  const tiers = ["hd", "md", "sm", "xs"];
  return (payload.data?.data ?? []).flatMap((item) => {
    const tier = tiers.map((name) => item.file?.[name]).find((candidate) => candidate?.mp4?.url || candidate?.gif?.url);
    const mp4 = tier?.mp4;
    const gif = tier?.gif;
    const mediaUrl = mp4?.url || gif?.url;
    if (!mediaUrl) return [];
    return [{
      provider: "klipy",
      id: item.id != null ? String(item.id) : hashBuffer(Buffer.from(`${query}:${item.title ?? ""}`)).slice(0, 10),
      query,
      title: item.title?.trim() || query,
      mediaUrl,
      sourceUrl: gif?.url || mp4?.url || mediaUrl,
      width: Number(mp4?.width ?? gif?.width ?? 0),
      height: Number(mp4?.height ?? gif?.height ?? 0),
    }];
  });
}

async function downloadCandidate(candidate) {
  const response = await fetch(candidate.mediaUrl);
  if (!response.ok) {
    return null;
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 20_000 || bytes.length > 8_000_000) {
    return null;
  }
  const extension = /\.gif(?:$|[?#])/i.test(candidate.mediaUrl) ? ".gif" : ".mp4";
  const tempFile = path.join(tempDir, `${candidate.provider}-${candidate.id}${extension}`);
  await writeFile(tempFile, bytes);
  return { tempFile, bytes, extension };
}

function probeMedia(filePath) {
  const raw = execFileSync("ffprobe", [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height,nb_frames,duration:format=duration",
    "-of", "json",
    filePath,
  ], { encoding: "utf8" });
  const payload = JSON.parse(raw);
  const stream = payload.streams?.[0] ?? {};
  const duration = Number(stream.duration ?? payload.format?.duration ?? 0);
  return {
    width: Number(stream.width ?? 0),
    height: Number(stream.height ?? 0),
    frames: Number(stream.nb_frames ?? 0) || null,
    durationSec: Number.isFinite(duration) ? duration : 0,
  };
}

function isUsefulSpeedTitle(value) {
  const titleOnly = value.replace(/\b(?:ishowspeed reaction meme|i show speed reaction|ishowspeed shocked reaction|ishowspeed confused reaction|ishowspeed funny reaction|ishowspeed screaming reaction|ishowspeed laugh reaction|ishowspeed side eye|speed streamer reaction|speed streamer meme|speed twitch streamer reaction|speed youtube streamer reaction|speed headphones reaction|speed gaming reaction|speed meme reaction|speed funny face reaction)\b/gi, " ");
  if (/\b(son\s+gif|chuu|strawberry|boat speed|driving you know me|character dancing|speedometer|wheel|hamster|messi|persona|cracking up|massachusetts|ohio|sonic|star\s*wars|star\s*trek|warp|hyperspace|spaceship|speed\s*lines|speedrun|running|runner|car|gtr|shiba|doge|dog)\b/i.test(value)) {
    return false;
  }
  return /\b(ishowspeed|i\s*show\s*speed|shocked\s+speed|speed\s+i\s*show\s*speed|darren\s+watkins)\b/i.test(titleOnly);
}

function manifestEntry({ file, candidate, bytes, probe, priority }) {
  return {
    file,
    category: "speed-meme",
    title: `speed meme: ${candidate.title}`.replace(/\s+/g, " ").trim(),
    tags: [
      "speed-meme",
      "speed meme",
      "IShowSpeed",
      "i show speed",
      "speed streamer",
      "speed streamer reaction",
      "fast reaction speed meme",
      "hook",
      "opening",
      "speed",
      "scroll-stopper",
      ...candidate.query.toLowerCase().split(/[^a-z0-9]+/).filter((item) => item.length >= 3).slice(0, 8),
    ],
    license: `${candidate.provider} reference media; verify rights before commercial publication`,
    source: `${candidate.provider} speed meme reference library`,
    sourceUrl: candidate.sourceUrl,
    originalMediaUrl: candidate.mediaUrl,
    priority,
    autoUse: true,
    bytes,
    width: probe.width,
    height: probe.height,
    frames: probe.frames,
    durationSec: Math.round(probe.durationSec * 100) / 100,
  };
}

await mkdir(tempDir, { recursive: true });
await mkdir(selectedArchiveDir, { recursive: true });

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const existingFiles = new Set((manifest.assets ?? []).map((asset) => asset.file));
const seenHashes = await existingHashes();
const seenSourceUrls = new Set((manifest.assets ?? []).map((asset) => asset.originalMediaUrl).filter(Boolean));

const rawCandidates = [];
for (const query of queries) {
  rawCandidates.push(...await searchGiphy(query, 6));
  rawCandidates.push(...await searchKlipy(query, 6));
}

const uniqueCandidates = [];
const seenCandidateUrls = new Set();
for (const candidate of rawCandidates) {
  if (!candidate.mediaUrl || seenCandidateUrls.has(candidate.mediaUrl) || seenSourceUrls.has(candidate.mediaUrl)) {
    continue;
  }
  seenCandidateUrls.add(candidate.mediaUrl);
  if (!isUsefulSpeedTitle(`${candidate.title} ${candidate.query}`)) {
    continue;
  }
  uniqueCandidates.push(candidate);
}

const added = [];
for (const candidate of uniqueCandidates) {
  if (added.length >= targetCount) break;
  const downloaded = await downloadCandidate(candidate).catch(() => null);
  if (!downloaded) continue;
  const hash = hashBuffer(downloaded.bytes);
  if (seenHashes.has(hash)) {
    await rm(downloaded.tempFile, { force: true });
    continue;
  }
  let probe;
  try {
    probe = probeMedia(downloaded.tempFile);
  } catch {
    await rm(downloaded.tempFile, { force: true });
    continue;
  }
  if (
    probe.width < 160 ||
    probe.height < 120 ||
    probe.durationSec < 0.45 ||
    probe.durationSec > 8.5
  ) {
    await rm(downloaded.tempFile, { force: true });
    continue;
  }
  const index = String(added.length + 1).padStart(2, "0");
  let filename = `s${index}-${candidate.provider}-${slugify(candidate.title)}${downloaded.extension}`;
  while (existingFiles.has(filename) || existsSync(path.join(reactionsDir, filename))) {
    filename = `s${index}-${candidate.provider}-${slugify(candidate.title)}-${hash.slice(0, 6)}${downloaded.extension}`;
  }
  const projectFile = path.join(reactionsDir, filename);
  await copyFile(downloaded.tempFile, projectFile);
  await rm(downloaded.tempFile, { force: true });
  await copyFile(projectFile, path.join(selectedArchiveDir, filename)).catch(() => undefined);
  seenHashes.add(hash);
  existingFiles.add(filename);
  const entry = manifestEntry({
    file: filename,
    candidate,
    bytes: downloaded.bytes.length,
    probe,
    priority: 98 - Math.min(8, added.length),
  });
  manifest.assets.push(entry);
  added.push(entry);
}

manifest.source = `${manifest.source}; speed memes added on 2026-06-23`;
manifest.policy = `${manifest.policy} Hook speed memes are explicitly tagged speed-meme and reserved for opening hooks.`;
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

console.log(JSON.stringify({
  archiveRoot,
  searched: rawCandidates.length,
  considered: uniqueCandidates.length,
  added: added.map((entry) => ({
    file: entry.file,
    title: entry.title,
    width: entry.width,
    height: entry.height,
    durationSec: entry.durationSec,
    bytes: entry.bytes,
  })),
}, null, 2));

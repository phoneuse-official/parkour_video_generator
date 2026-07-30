/**
 * Auto-attribution matcher core (self-improve loop, attribution side).
 *
 * Pure decision logic + Supabase REST helpers for
 * scripts/match-post-attribution.ts: pull unattributed enterprise_social_posts,
 * hash their thumbnails (64-bit dHash, same algorithm as the artifact phash
 * sweep), match against forge_artifact_features rows carrying features.phash /
 * features.phashCoverHex, and write original_video_filename back — guarded by
 * a distance threshold, a distinct-basename margin, and a temporal gate.
 *
 * HARD RULES (mirrors forgeFeatureSync.ts):
 * - Production never blocks on this module: every network failure is returned
 *   as a summary error / skip reason, never thrown out of runAttributionSweep.
 * - The attribution PATCH always carries `original_video_filename=is.null` so
 *   the write is idempotent and race-safe against the immutable-once-set
 *   column (the DB trigger owns variant tagging; 0 rows updated is fine).
 * - raw_payload duration is NEVER read (unreliable per contract).
 *
 * Deliberately runtime-light (no "server-only", no GENERATED_DIR modules,
 * sharp loaded lazily and only by the real image hasher) so the node:test
 * suite can import everything else directly and mock fetch/hashing.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";

import type { SupabaseTarget } from "@/lib/forgeFeatureSync";
import { hammingDistance, isPerceptualHashHex } from "@/lib/perceptualHash";

// ---------------------------------------------------------------------------
// Hash comparison (dHash itself lives in perceptualHash.ts — the SAME module
// the artifact sweep uses, so thumbnail and artifact hashes share one space)
// ---------------------------------------------------------------------------

/** Hamming distance between two 16-char hex hashes. Unlike the strict
 * perceptualHash.hammingDistance, malformed input returns Infinity here —
 * features.phash values arrive from a jsonb catch-all, so a bad hash is a
 * data condition that must simply never win a match, not a crash. */
export function hammingDistanceHex(a: string | null | undefined, b: string | null | undefined): number {
  const hexA = typeof a === "string" ? a.trim().toLowerCase() : "";
  const hexB = typeof b === "string" ? b.trim().toLowerCase() : "";
  if (!isPerceptualHashHex(hexA) || !isPerceptualHashHex(hexB)) return Number.POSITIVE_INFINITY;
  return hammingDistance(hexA, hexB);
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export type AttributionConfig = {
  /** PARKOURFORGE_AUTO_ATTRIBUTION === "1" */
  enabled: boolean;
  /** PARKOURFORGE_ATTRIBUTION_WINDOW_DAYS, default 14 */
  windowDays: number;
  /** PARKOURFORGE_ATTRIBUTION_MAX_DISTANCE, default 10 */
  maxDistance: number;
  /** PARKOURFORGE_ATTRIBUTION_MIN_MARGIN, default 6 (distinct basenames only) */
  minMargin: number;
  /** PARKOURFORGE_ATTRIBUTION_MAX_POSTS, default 25 per run */
  maxPostsPerRun: number;
  /** 5 MB thumbnail cap */
  thumbnailMaxBytes: number;
  /** 10 s thumbnail timeout */
  thumbnailTimeoutMs: number;
  /** PARKOURFORGE_ATTRIBUTION_ACCOUNT_MAP JSON: account_id -> workspace slug
   * (dapital|cluely). Unknown account ids match against all rows. */
  accountWorkspaceMap: Record<string, string>;
  /** PARKOURFORGE_ATTRIBUTION_AUDIT_LOG, append-only JSONL decision trail */
  auditLogPath: string;
  /** PARKOURFORGE_ATTRIBUTION_RETRY_COOLDOWN_MINUTES, default 360: a post
   * whose thumbnail was fetched but rejected (ambiguous) or skipped is not
   * re-downloaded until the cooldown elapses — without this the 30-min timer
   * re-fetches the same rejected thumbnails ~48x/day and, under today's
   * shared-cover regime, the newest rejects monopolize every per-run slot and
   * starve the older backlog. */
  retryCooldownMinutes: number;
  /** PARKOURFORGE_ATTRIBUTION_STATE_PATH: small JSON negative-cache
   * (post id -> last attempt) backing the cooldown. */
  statePath: string;
};

export const DEFAULT_ATTRIBUTION_AUDIT_LOG = "/data/parkourforge/runtime/logs/auto-attribution.jsonl";
export const DEFAULT_ATTRIBUTION_STATE_PATH = "/data/parkourforge/runtime/logs/auto-attribution-state.json";

/** Static account_id -> workspace map. Intentionally empty in-repo (account
 * ids are deployment data); populate via PARKOURFORGE_ATTRIBUTION_ACCOUNT_MAP. */
export const DEFAULT_ACCOUNT_WORKSPACE_MAP: Record<string, string> = {};

function positiveIntFromEnv(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt((raw ?? "").trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseAccountWorkspaceMap(raw: string | undefined): Record<string, string> {
  if (!raw?.trim()) return { ...DEFAULT_ACCOUNT_WORKSPACE_MAP };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...DEFAULT_ACCOUNT_WORKSPACE_MAP };
    }
    const map: Record<string, string> = { ...DEFAULT_ACCOUNT_WORKSPACE_MAP };
    for (const [accountId, workspace] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof workspace === "string" && workspace.trim() && accountId.trim()) {
        map[accountId.trim()] = workspace.trim().toLowerCase();
      }
    }
    return map;
  } catch {
    // A malformed override must degrade to "match against all rows", never
    // crash the timer unit.
    return { ...DEFAULT_ACCOUNT_WORKSPACE_MAP };
  }
}

export function resolveAttributionConfig(env: Record<string, string | undefined> = process.env): AttributionConfig {
  return {
    enabled: env.PARKOURFORGE_AUTO_ATTRIBUTION?.trim() === "1",
    windowDays: positiveIntFromEnv(env.PARKOURFORGE_ATTRIBUTION_WINDOW_DAYS, 14),
    maxDistance: positiveIntFromEnv(env.PARKOURFORGE_ATTRIBUTION_MAX_DISTANCE, 10),
    minMargin: positiveIntFromEnv(env.PARKOURFORGE_ATTRIBUTION_MIN_MARGIN, 6),
    maxPostsPerRun: positiveIntFromEnv(env.PARKOURFORGE_ATTRIBUTION_MAX_POSTS, 25),
    thumbnailMaxBytes: 5 * 1024 * 1024,
    thumbnailTimeoutMs: 10_000,
    accountWorkspaceMap: parseAccountWorkspaceMap(env.PARKOURFORGE_ATTRIBUTION_ACCOUNT_MAP),
    auditLogPath: env.PARKOURFORGE_ATTRIBUTION_AUDIT_LOG?.trim() || DEFAULT_ATTRIBUTION_AUDIT_LOG,
    retryCooldownMinutes: positiveIntFromEnv(env.PARKOURFORGE_ATTRIBUTION_RETRY_COOLDOWN_MINUTES, 360),
    statePath: env.PARKOURFORGE_ATTRIBUTION_STATE_PATH?.trim() || DEFAULT_ATTRIBUTION_STATE_PATH,
  };
}

// ---------------------------------------------------------------------------
// Row projections
// ---------------------------------------------------------------------------

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export type SocialPostCandidate = {
  id: string;
  platform: string | null;
  thumbnailUrl: string;
  postedAt: string | null;
  accountId: string | null;
};

export function mapSocialPostRow(row: Record<string, unknown>): SocialPostCandidate | null {
  const id = stringOrNull(row.id) ?? (typeof row.id === "number" ? String(row.id) : null);
  const thumbnailUrl = stringOrNull(row.thumbnail_url);
  if (!id || !thumbnailUrl) return null;
  return {
    id,
    platform: stringOrNull(row.platform),
    thumbnailUrl,
    postedAt: stringOrNull(row.posted_at),
    accountId: stringOrNull(row.account_id) ?? (typeof row.account_id === "number" ? String(row.account_id) : null),
  };
}

export type ArtifactHashCandidate = {
  filename: string;
  artifactId: string | null;
  /** features.brand ?? features.workspace_slug ?? company_id column */
  workspace: string | null;
  /** features.artifact_created_at (local registry render-registration time,
   * stamped by buildFeatureRow alongside phash) when present; otherwise the
   * Supabase row created_at. */
  createdAt: string | null;
  /** True when createdAt fell back to the Supabase row created_at — that is
   * the SYNC export time, an upper bound that can trail the actual render by
   * a day or more, so the temporal gate must apply slack instead of rejecting
   * every post published before the sync cursor reached the artifact. */
  createdAtIsSyncTime: boolean;
  phash: string | null;
  phashCoverHex: string | null;
};

export function mapFeatureRowToCandidate(row: Record<string, unknown>): ArtifactHashCandidate | null {
  const filename = stringOrNull(row.artifact_filename);
  if (!filename) return null;
  const features = row.features && typeof row.features === "object" && !Array.isArray(row.features)
    ? row.features as Record<string, unknown>
    : {};
  const phash = stringOrNull(features.phash);
  const phashCoverHex = stringOrNull(features.phashCoverHex);
  if (!phash && !phashCoverHex) return null;
  const workspace = stringOrNull(features.brand) ??
    stringOrNull(features.workspace_slug) ??
    stringOrNull(row.company_id);
  const artifactCreatedAt = stringOrNull(features.artifact_created_at);
  return {
    filename,
    artifactId: stringOrNull(features.artifact_id),
    workspace: workspace ? workspace.toLowerCase() : null,
    createdAt: artifactCreatedAt ?? stringOrNull(row.created_at),
    createdAtIsSyncTime: artifactCreatedAt === null,
    phash,
    phashCoverHex,
  };
}

/** Workspace scoping — STRICT for mapped accounts (external review P1): when
 * the post's account maps to a known workspace, candidates are ONLY rows
 * whose workspace matches. Rows with no workspace signal are excluded — an
 * unlabeled artifact of the OTHER brand matching a brand-mapped post would
 * write a permanent (immutable-column) cross-brand attribution, which is
 * strictly worse than deferring: the unlabeled row re-enters scope as soon as
 * the exporter syncs its company_id. Workspace-null artifacts stay candidates
 * ONLY for unmapped accounts, where neither side carries workspace evidence. */
export function filterCandidatesForPost(
  post: Pick<SocialPostCandidate, "accountId">,
  candidates: ArtifactHashCandidate[],
  accountWorkspaceMap: Record<string, string>,
): ArtifactHashCandidate[] {
  const workspace = post.accountId ? accountWorkspaceMap[post.accountId] : undefined;
  if (!workspace) return candidates;
  return candidates.filter((candidate) => candidate.workspace === workspace);
}

// ---------------------------------------------------------------------------
// Match evaluation (the confidence gate)
// ---------------------------------------------------------------------------

export type MatchRejectReason =
  | "no_candidates"
  | "distance_above_threshold"
  | "margin_too_small"
  | "single_candidate"
  | "temporal_signal_missing"
  | "posted_before_artifact";

/** Slack applied to the temporal gate when the artifact age signal is the
 * Supabase sync export time rather than the render-registration time: the
 * feature row is only created when the scheduled sync's cursor reaches the
 * artifact, which routinely trails a same-day post by a day or more. */
export const SYNC_CREATED_AT_SLACK_MS = 48 * 60 * 60 * 1000;

export type MatchEvaluation =
  | {
    decision: "accepted";
    filename: string;
    artifactId: string | null;
    bestDistance: number;
    secondBestDistance: number | null;
  }
  | {
    decision: "rejected";
    reason: MatchRejectReason;
    bestFilename: string | null;
    bestDistance: number | null;
    secondBestDistance: number | null;
  };

type RankedCandidate = { candidate: ArtifactHashCandidate; distance: number };

/** Best (minimum) distance for one artifact across both stored hashes. */
export function candidateDistance(postHash: string, candidate: ArtifactHashCandidate): number {
  return Math.min(
    hammingDistanceHex(postHash, candidate.phash),
    hammingDistanceHex(postHash, candidate.phashCoverHex),
  );
}

/**
 * Accept rule — ALL FOUR required:
 * 1. best hamming distance <= maxDistance;
 * 2. at least TWO distinct artifact basenames produced a finite distance —
 *    a lone candidate carries zero disambiguation evidence, and during
 *    partial phash coverage (the sweep backfills only a few artifacts per
 *    tick) accepting it wires the post to whichever visually-similar artifact
 *    happened to be hashed first; original_video_filename is immutable, so
 *    that error would be permanent;
 * 3. second_best - best >= minMargin, where second_best is the best distance
 *    among candidates with a DIFFERENT artifact basename (duplicate rows for
 *    the same file never count against the margin);
 * 4. temporal gate, FAIL CLOSED (external review P1): BOTH a parseable
 *    posted_at AND a parseable artifact created_at are REQUIRED, with
 *    posted_at >= created_at (48h slack when the only age signal is the sync
 *    export time). A missing or unparseable timestamp on either side rejects
 *    (temporal_signal_missing) — absent evidence is not a pass, because the
 *    write target is an immutable-once-set column.
 * Anything else is rejected (logged as ambiguous by the sweep).
 */
export function evaluateMatch(
  postHash: string,
  postedAt: string | null,
  candidates: ArtifactHashCandidate[],
  config: Pick<AttributionConfig, "maxDistance" | "minMargin">,
): MatchEvaluation {
  const bestByFilename = new Map<string, RankedCandidate>();
  for (const candidate of candidates) {
    const distance = candidateDistance(postHash, candidate);
    if (!Number.isFinite(distance)) continue;
    const existing = bestByFilename.get(candidate.filename);
    if (!existing || distance < existing.distance) {
      bestByFilename.set(candidate.filename, { candidate, distance });
    }
  }
  const ranked = [...bestByFilename.values()].sort((a, b) => a.distance - b.distance);
  if (ranked.length === 0) {
    return { decision: "rejected", reason: "no_candidates", bestFilename: null, bestDistance: null, secondBestDistance: null };
  }
  const best = ranked[0];
  const secondBestDistance = ranked.length > 1 ? ranked[1].distance : null;
  if (best.distance > config.maxDistance) {
    return {
      decision: "rejected",
      reason: "distance_above_threshold",
      bestFilename: best.candidate.filename,
      bestDistance: best.distance,
      secondBestDistance,
    };
  }
  if (secondBestDistance === null) {
    // Lone distinct basename: nothing to measure a margin against, so the
    // margin gate would be silently skipped. Under partial hash coverage the
    // true artifact may simply not be hashed yet — refuse rather than write a
    // permanent (immutable-column) attribution on zero disambiguation
    // evidence. Coverage growth turns this into a normal margin decision.
    return {
      decision: "rejected",
      reason: "single_candidate",
      bestFilename: best.candidate.filename,
      bestDistance: best.distance,
      secondBestDistance,
    };
  }
  if (secondBestDistance - best.distance < config.minMargin) {
    return {
      decision: "rejected",
      reason: "margin_too_small",
      bestFilename: best.candidate.filename,
      bestDistance: best.distance,
      secondBestDistance,
    };
  }
  // Temporal gate — FAILS CLOSED. A match requires BOTH timestamps to parse;
  // a missing/unparseable side means the causality check cannot run, and an
  // unverifiable match must not be written to an immutable column.
  const postedMs = postedAt ? Date.parse(postedAt) : Number.NaN;
  const createdMs = best.candidate.createdAt ? Date.parse(best.candidate.createdAt) : Number.NaN;
  if (!Number.isFinite(postedMs) || !Number.isFinite(createdMs)) {
    return {
      decision: "rejected",
      reason: "temporal_signal_missing",
      bestFilename: best.candidate.filename,
      bestDistance: best.distance,
      secondBestDistance,
    };
  }
  const temporalSlackMs = best.candidate.createdAtIsSyncTime ? SYNC_CREATED_AT_SLACK_MS : 0;
  if (postedMs < createdMs - temporalSlackMs) {
    return {
      decision: "rejected",
      reason: "posted_before_artifact",
      bestFilename: best.candidate.filename,
      bestDistance: best.distance,
      secondBestDistance,
    };
  }
  return {
    decision: "accepted",
    filename: best.candidate.filename,
    artifactId: best.candidate.artifactId,
    bestDistance: best.distance,
    secondBestDistance,
  };
}

// ---------------------------------------------------------------------------
// Supabase REST
// ---------------------------------------------------------------------------

const SUPABASE_REQUEST_TIMEOUT_MS = 30_000;
const FEATURE_PAGE_SIZE = 1000;
const FEATURE_MAX_PAGES = 50;

function supabaseHeaders(target: SupabaseTarget): Record<string, string> {
  return {
    apikey: target.serviceRoleKey,
    Authorization: `Bearer ${target.serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

/** Fetch overscan: the query cannot see the local cooldown cache, so pull a
 * few pages worth of candidates and let the sweep skip cooled-down posts
 * locally — otherwise the newest N rejected posts permanently occupy every
 * slot of the newest-first LIMIT and the older backlog is never scanned. */
export function candidatePostsFetchLimit(maxPostsPerRun: number): number {
  return Math.min(200, maxPostsPerRun * 4);
}

/** Unattributed candidate posts inside the attribution window, newest first,
 * overscanned past the per-run cap (see candidatePostsFetchLimit).
 * raw_payload is intentionally NOT selected. */
export function buildCandidatePostsUrl(target: SupabaseTarget, config: AttributionConfig, now: Date): string {
  const windowStart = new Date(now.getTime() - config.windowDays * 24 * 60 * 60 * 1000).toISOString();
  const params = [
    "select=id,platform,thumbnail_url,posted_at,account_id",
    "original_video_filename=is.null",
    "thumbnail_url=not.is.null",
    `posted_at=gte.${encodeURIComponent(windowStart)}`,
    "order=posted_at.desc",
    `limit=${candidatePostsFetchLimit(config.maxPostsPerRun)}`,
  ];
  return `${target.url}/rest/v1/enterprise_social_posts?${params.join("&")}`;
}

export async function fetchCandidatePosts(
  target: SupabaseTarget,
  config: AttributionConfig,
  fetchImpl: typeof fetch,
  now: Date,
): Promise<SocialPostCandidate[]> {
  const response = await fetchImpl(buildCandidatePostsUrl(target, config, now), {
    method: "GET",
    headers: supabaseHeaders(target),
    signal: AbortSignal.timeout(SUPABASE_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`enterprise_social_posts read HTTP ${response.status}: ${detail}`);
  }
  const rows = await response.json() as unknown;
  if (!Array.isArray(rows)) throw new Error("enterprise_social_posts read returned a non-array page");
  return (rows as Record<string, unknown>[])
    .map(mapSocialPostRow)
    .filter((row): row is SocialPostCandidate => row !== null);
}

/** Pages through forge_artifact_features rows where features.phash is set
 * (fetched once per run and cached in memory by the sweep). select=* keeps
 * this tolerant of schema drift (created_at may not exist on older tables). */
export async function fetchArtifactHashCandidates(
  target: SupabaseTarget,
  fetchImpl: typeof fetch,
): Promise<ArtifactHashCandidate[]> {
  const candidates: ArtifactHashCandidate[] = [];
  for (let page = 0; ; page += 1) {
    if (page >= FEATURE_MAX_PAGES) {
      throw new Error(`forge_artifact_features read exceeded ${FEATURE_MAX_PAGES} pages; aborting instead of looping forever`);
    }
    const offset = page * FEATURE_PAGE_SIZE;
    const params = [
      "select=*",
      "features->>phash=not.is.null",
      "order=artifact_filename.asc",
      `limit=${FEATURE_PAGE_SIZE}`,
      `offset=${offset}`,
    ];
    const endpoint = `${target.url}/rest/v1/forge_artifact_features?${params.join("&")}`;
    const response = await fetchImpl(endpoint, {
      method: "GET",
      headers: supabaseHeaders(target),
      signal: AbortSignal.timeout(SUPABASE_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error(`forge_artifact_features read HTTP ${response.status}: ${detail}`);
    }
    const rows = await response.json() as unknown;
    if (!Array.isArray(rows)) throw new Error("forge_artifact_features read returned a non-array page");
    for (const row of rows as Record<string, unknown>[]) {
      const candidate = mapFeatureRowToCandidate(row);
      if (candidate) candidates.push(candidate);
    }
    if (rows.length < FEATURE_PAGE_SIZE) return candidates;
  }
}

// ---------------------------------------------------------------------------
// Thumbnail download (every failure is a skip). thumbnail_url is DB data
// ingested from platform payloads — treat it as hostile: the matcher runs on
// the VPS holding the service-role key, so this fetch must never be usable to
// probe internal endpoints (SSRF) or to buffer unbounded bytes into memory.
// Hardening: http(s) only; DNS-resolved private/link-local/loopback targets
// rejected; redirects followed manually with each hop re-validated; response
// must declare an image/* content-type; body is STREAM-read with an
// incremental byte cap (a falsified/absent content-length cannot bypass it).
// ---------------------------------------------------------------------------

export type ThumbnailDownloadResult =
  | { ok: true; bytes: Buffer }
  | { ok: false; reason: string };

export type HostLookup = (hostname: string) => Promise<Array<{ address: string }>>;

const MAX_THUMBNAIL_REDIRECTS = 3;

const defaultHostLookup: HostLookup = async (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

/** Private / link-local / loopback / otherwise non-public address? */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const octets = address.split(".").map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((value) => !Number.isFinite(value))) return true;
    const [a, b] = octets;
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) || // 192.0.0.0/24 + 192.0.2.0/24 doc range
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224 // multicast + reserved
    );
  }
  if (family === 6) {
    const lower = address.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (lower === "::" || lower === "::1") return true;
    return (
      lower.startsWith("fe8") || lower.startsWith("fe9") ||
      lower.startsWith("fea") || lower.startsWith("feb") || // fe80::/10
      lower.startsWith("fc") || lower.startsWith("fd") || // fc00::/7
      lower.startsWith("ff") // multicast
    );
  }
  // Not an IP literal at all — callers must resolve first.
  return true;
}

/** http(s)-only, no credentials in the URL, and every DNS answer public.
 * Returns null when safe, otherwise the human-readable rejection reason.
 * NOTE: classic DNS-rebinding (validate-then-refetch) is not fully closed —
 * fetch re-resolves — but combined with the image/* + stream-cap checks the
 * exploitable surface is a rebinding server returning image bytes, which
 * leaks nothing to the matcher's caller. */
export async function validateThumbnailUrl(rawUrl: string, lookup: HostLookup): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return `thumbnail url unparseable`;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return `thumbnail url scheme ${parsed.protocol} not allowed`;
  }
  if (parsed.username || parsed.password) return "thumbnail url carries credentials";
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostname) return "thumbnail url has no host";
  if (isIP(hostname)) {
    return isPrivateAddress(hostname) ? `thumbnail host ${hostname} is not public` : null;
  }
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    return `thumbnail host ${hostname} is not public`;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(hostname);
  } catch (error) {
    return `thumbnail host ${hostname} did not resolve: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!addresses.length) return `thumbnail host ${hostname} did not resolve`;
  for (const { address } of addresses) {
    if (isPrivateAddress(address)) return `thumbnail host ${hostname} resolves to non-public ${address}`;
  }
  return null;
}

/** Stream-read a response body, aborting as soon as maxBytes is exceeded —
 * the cap must hold even when content-length is absent or falsified. */
async function readBodyCapped(response: Response, maxBytes: number): Promise<Buffer | null> {
  const body = response.body;
  if (!body) {
    // Null body (204-class responses / exotic test doubles): the empty-body
    // check downstream rejects it.
    return Buffer.alloc(0);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function downloadThumbnail(
  url: string,
  options: {
    maxBytes: number;
    timeoutMs: number;
    fetchImpl: typeof fetch;
    /** DNS resolver override (tests). Defaults to node:dns lookup. */
    lookupImpl?: HostLookup;
  },
): Promise<ThumbnailDownloadResult> {
  const lookup = options.lookupImpl ?? defaultHostLookup;
  try {
    let currentUrl = url;
    let response: Response | null = null;
    for (let hop = 0; ; hop += 1) {
      const rejection = await validateThumbnailUrl(currentUrl, lookup);
      if (rejection) return { ok: false, reason: rejection };
      const hopResponse = await options.fetchImpl(currentUrl, {
        method: "GET",
        // Manual redirects: every hop target is re-validated above, so a
        // public CDN URL cannot bounce the fetch into a private endpoint.
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const status = hopResponse.status;
      if (status >= 300 && status < 400) {
        const location = hopResponse.headers.get("location");
        await hopResponse.body?.cancel().catch(() => {});
        if (!location) return { ok: false, reason: `thumbnail redirect ${status} without location` };
        if (hop + 1 > MAX_THUMBNAIL_REDIRECTS) {
          return { ok: false, reason: `thumbnail exceeded ${MAX_THUMBNAIL_REDIRECTS} redirects` };
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      response = hopResponse;
      break;
    }
    if (!response.ok) return { ok: false, reason: `thumbnail HTTP ${response.status}` };
    const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/")) {
      // The bytes go straight into sharp/libvips — never feed it something
      // the origin does not even claim is an image.
      return { ok: false, reason: `thumbnail content-type ${contentType || "(missing)"} is not image/*` };
    }
    const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
      return { ok: false, reason: `thumbnail content-length ${contentLength} exceeds ${options.maxBytes}` };
    }
    const bytes = await readBodyCapped(response, options.maxBytes);
    if (bytes === null) {
      return { ok: false, reason: `thumbnail body exceeds ${options.maxBytes}` };
    }
    if (bytes.byteLength === 0) return { ok: false, reason: "thumbnail body empty" };
    return { ok: true, bytes };
  } catch (error) {
    return { ok: false, reason: `thumbnail download failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

// ---------------------------------------------------------------------------
// Attribution write (idempotent, race-safe)
// ---------------------------------------------------------------------------

export type AttributionPatchRequest = {
  url: string;
  init: {
    method: "PATCH";
    headers: Record<string, string>;
    body: string;
  };
};

/** `id=eq.<id>&original_video_filename=is.null` — the is.null predicate makes
 * the write idempotent and race-safe against the immutable-once-set column.
 * Payload is EXACTLY {original_video_filename}; the DB trigger owns variant
 * tagging. return=representation lets the caller distinguish "written" from
 * "someone else already attributed it" (0 rows — fine). */
export function buildAttributionPatchRequest(
  target: SupabaseTarget,
  postId: string,
  artifactFilename: string,
): AttributionPatchRequest {
  const params = [
    `id=eq.${encodeURIComponent(postId)}`,
    "original_video_filename=is.null",
  ];
  return {
    url: `${target.url}/rest/v1/enterprise_social_posts?${params.join("&")}`,
    init: {
      method: "PATCH",
      headers: {
        ...supabaseHeaders(target),
        Prefer: "return=representation",
      },
      body: JSON.stringify({ original_video_filename: artifactFilename }),
    },
  };
}

export type AttributionWriteOutcome =
  | { outcome: "written" }
  | { outcome: "already_attributed" }
  | { outcome: "failed"; detail: string };

export async function applyAttribution(
  target: SupabaseTarget,
  postId: string,
  artifactFilename: string,
  fetchImpl: typeof fetch,
): Promise<AttributionWriteOutcome> {
  const request = buildAttributionPatchRequest(target, postId, artifactFilename);
  try {
    const response = await fetchImpl(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(SUPABASE_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      return { outcome: "failed", detail: `HTTP ${response.status}: ${detail}` };
    }
    const rows = await response.json().catch(() => null) as unknown;
    if (Array.isArray(rows) && rows.length === 0) return { outcome: "already_attributed" };
    return { outcome: "written" };
  } catch (error) {
    return { outcome: "failed", detail: error instanceof Error ? error.message : String(error) };
  }
}

// ---------------------------------------------------------------------------
// Audit trail (append-only JSONL)
// ---------------------------------------------------------------------------

export type AttributionAuditEntry = {
  at: string;
  postId: string;
  platform: string | null;
  decision: "attributed" | "already_attributed" | "ambiguous" | "skipped" | "write_failed";
  reason?: string;
  matchedFilename?: string;
  bestDistance?: number | null;
  secondBestDistance?: number | null;
};

export async function appendAuditLine(logPath: string, entry: AttributionAuditEntry): Promise<void> {
  await mkdir(path.dirname(logPath), { recursive: true });
  await appendFile(logPath, `${JSON.stringify(entry)}\n`, "utf8");
}

// ---------------------------------------------------------------------------
// Negative cache (retry cooldown state, small local JSON file)
// ---------------------------------------------------------------------------

export type AttributionSweepState = {
  version: 1;
  /** post id -> ISO timestamp of the last non-attributed terminal decision
   * (ambiguous/skipped). Attributed posts drop out of the candidate query via
   * the is.null filter and need no entry. */
  lastTriedAt: Record<string, string>;
};

export function emptyAttributionState(): AttributionSweepState {
  return { version: 1, lastTriedAt: {} };
}

/** Corrupt/missing state degrades to empty — the cooldown is an optimization,
 * never a correctness gate, so it must not crash or wedge the timer unit. */
export async function readAttributionState(statePath: string): Promise<AttributionSweepState> {
  try {
    const raw = JSON.parse(await readFile(statePath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyAttributionState();
    const lastTriedAt: Record<string, string> = {};
    const rawMap = (raw as { lastTriedAt?: unknown }).lastTriedAt;
    if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
      for (const [postId, at] of Object.entries(rawMap as Record<string, unknown>)) {
        if (typeof at === "string" && Number.isFinite(Date.parse(at))) lastTriedAt[postId] = at;
      }
    }
    return { version: 1, lastTriedAt };
  } catch {
    return emptyAttributionState();
  }
}

export async function writeAttributionState(statePath: string, state: AttributionSweepState): Promise<void> {
  await mkdir(path.dirname(statePath), { recursive: true });
  const tempPath = `${statePath}.tmp-${process.pid}`;
  await writeFile(tempPath, JSON.stringify(state), "utf8");
  await rename(tempPath, statePath);
}

/** Drop entries older than the attribution window (+2d grace) so the file
 * stays bounded by the posts that can still be selected. */
export function pruneAttributionState(
  state: AttributionSweepState,
  now: Date,
  windowDays: number,
): AttributionSweepState {
  const cutoffMs = now.getTime() - (windowDays + 2) * 24 * 60 * 60 * 1000;
  const lastTriedAt: Record<string, string> = {};
  for (const [postId, at] of Object.entries(state.lastTriedAt)) {
    const atMs = Date.parse(at);
    if (Number.isFinite(atMs) && atMs >= cutoffMs) lastTriedAt[postId] = at;
  }
  return { version: 1, lastTriedAt };
}

export function isPostInCooldown(
  state: AttributionSweepState,
  postId: string,
  now: Date,
  cooldownMinutes: number,
): boolean {
  const at = state.lastTriedAt[postId];
  if (!at) return false;
  const atMs = Date.parse(at);
  return Number.isFinite(atMs) && now.getTime() - atMs < cooldownMinutes * 60 * 1000;
}

// ---------------------------------------------------------------------------
// Sweep orchestrator
// ---------------------------------------------------------------------------

export type AcceptedAttribution = {
  postId: string;
  platform: string | null;
  artifactFilename: string;
  artifactId: string | null;
  distance: number;
  matchedAt: string;
};

/** The features patch an accepted match pushes through the
 * forge_merge_features RPC (docs/selfimprove/forge-rpc.sql) — the DB-side
 * jsonb merge keeps the key safe from the exporter's concurrent upsert. The
 * SAME shape is stamped into local metadata.autoAttribution, which
 * buildFeatureRow re-exports on every later sync (the durable path). */
export function buildAutoAttributionPatch(match: AcceptedAttribution): Record<string, unknown> {
  return {
    autoAttribution: {
      postId: match.postId,
      platform: match.platform,
      distance: match.distance,
      matchedAt: match.matchedAt,
    },
  };
}

export type AttributionSweepDeps = {
  target: SupabaseTarget;
  config: AttributionConfig;
  fetchImpl?: typeof fetch;
  /** Thumbnail bytes -> 16-char hex dHash (real path: dhashImageBuffer). */
  hashImage: (bytes: Buffer) => Promise<string>;
  /** Stamps metadata.autoAttribution on the winning local artifact. Failures
   * must be swallowed by the implementation or they surface as warnings here —
   * never as a sweep abort. */
  stampArtifact?: (match: AcceptedAttribution) => Promise<void>;
  /** Audit sink (real path: appendAuditLine). Failures are warn-only. */
  appendAudit?: (entry: AttributionAuditEntry) => Promise<void>;
  /** Negative-cache load/save (real path: readAttributionState /
   * writeAttributionState on config.statePath). Failures degrade to empty
   * state / warn-only save — never a sweep abort. */
  loadState?: () => Promise<AttributionSweepState>;
  saveState?: (state: AttributionSweepState) => Promise<void>;
  /** DNS resolver override for the thumbnail SSRF guard (tests). */
  lookupImpl?: HostLookup;
  now?: () => Date;
  warn?: (message: string) => void;
};

export type AttributionSweepSummary = {
  scannedPosts: number;
  attributed: number;
  alreadyAttributed: number;
  ambiguous: number;
  skipped: number;
  /** Posts skipped WITHOUT any network fetch because a recent run already
   * rejected them (negative cache) — bounds repeat thumbnail downloads. */
  cooldownSkipped: number;
  writeFailed: number;
  errors: string[];
};

/**
 * One matcher run. Every failure path is skip+log: a post whose thumbnail
 * cannot be downloaded/hashed is skipped this run; a Supabase read failure
 * ends the run with a summary error (the caller exits 0); a PATCH failure is
 * recorded per-post and the sweep continues. Nothing here throws.
 */
export async function runAttributionSweep(deps: AttributionSweepDeps): Promise<AttributionSweepSummary> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const warn = deps.warn ?? ((message: string) => console.warn(`match-attribution: ${message}`));
  const now = deps.now?.() ?? new Date();
  const runAt = now.toISOString();
  const summary: AttributionSweepSummary = {
    scannedPosts: 0,
    attributed: 0,
    alreadyAttributed: 0,
    ambiguous: 0,
    skipped: 0,
    cooldownSkipped: 0,
    writeFailed: 0,
    errors: [],
  };
  const audit = async (entry: AttributionAuditEntry) => {
    try {
      await deps.appendAudit?.(entry);
    } catch (error) {
      warn(`audit append failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  let state = emptyAttributionState();
  if (deps.loadState) {
    try {
      state = await deps.loadState();
    } catch (error) {
      warn(`attribution state load failed (starting empty): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  let stateDirty = false;
  const recordAttempt = (postId: string) => {
    state.lastTriedAt[postId] = runAt;
    stateDirty = true;
  };

  let fetchedPosts: SocialPostCandidate[];
  try {
    fetchedPosts = await fetchCandidatePosts(deps.target, deps.config, fetchImpl, now);
  } catch (error) {
    summary.errors.push(`candidate posts read failed: ${error instanceof Error ? error.message : String(error)}`);
    return summary;
  }
  // Negative cache: posts a recent run already rejected are skipped without
  // any network fetch, and the overscanned fetch (candidatePostsFetchLimit)
  // lets older posts claim the freed per-run slots instead of starving
  // behind the newest rejects forever.
  const posts: SocialPostCandidate[] = [];
  for (const post of fetchedPosts) {
    if (posts.length >= deps.config.maxPostsPerRun) break;
    if (isPostInCooldown(state, post.id, now, deps.config.retryCooldownMinutes)) {
      summary.cooldownSkipped += 1;
      continue;
    }
    posts.push(post);
  }
  const persistState = async () => {
    if (!deps.saveState || !stateDirty) return;
    try {
      await deps.saveState(pruneAttributionState(state, now, deps.config.windowDays));
    } catch (error) {
      warn(`attribution state save failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (posts.length === 0) {
    await persistState();
    return summary;
  }

  let artifacts: ArtifactHashCandidate[];
  try {
    artifacts = await fetchArtifactHashCandidates(deps.target, fetchImpl);
  } catch (error) {
    summary.errors.push(`artifact hash read failed: ${error instanceof Error ? error.message : String(error)}`);
    return summary;
  }
  if (artifacts.length === 0) {
    summary.errors.push("no artifact phash rows available; nothing to match");
    return summary;
  }

  for (const post of posts) {
    summary.scannedPosts += 1;
    const base = { at: runAt, postId: post.id, platform: post.platform } as const;

    const download = await downloadThumbnail(post.thumbnailUrl, {
      maxBytes: deps.config.thumbnailMaxBytes,
      timeoutMs: deps.config.thumbnailTimeoutMs,
      fetchImpl,
      lookupImpl: deps.lookupImpl,
    });
    if (!download.ok) {
      summary.skipped += 1;
      recordAttempt(post.id);
      await audit({ ...base, decision: "skipped", reason: download.reason });
      continue;
    }

    let postHash: string;
    try {
      postHash = await deps.hashImage(download.bytes);
    } catch (error) {
      summary.skipped += 1;
      recordAttempt(post.id);
      await audit({
        ...base,
        decision: "skipped",
        reason: `thumbnail hash failed: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    const scoped = filterCandidatesForPost(post, artifacts, deps.config.accountWorkspaceMap);
    const evaluation = evaluateMatch(postHash, post.postedAt, scoped, deps.config);
    if (evaluation.decision === "rejected") {
      summary.ambiguous += 1;
      recordAttempt(post.id);
      await audit({
        ...base,
        decision: "ambiguous",
        reason: evaluation.reason,
        matchedFilename: evaluation.bestFilename ?? undefined,
        bestDistance: evaluation.bestDistance,
        secondBestDistance: evaluation.secondBestDistance,
      });
      continue;
    }

    const write = await applyAttribution(deps.target, post.id, evaluation.filename, fetchImpl);
    if (write.outcome === "failed") {
      summary.writeFailed += 1;
      summary.errors.push(`post ${post.id} attribution write failed: ${write.detail}`);
      await audit({
        ...base,
        decision: "write_failed",
        reason: write.detail,
        matchedFilename: evaluation.filename,
        bestDistance: evaluation.bestDistance,
        secondBestDistance: evaluation.secondBestDistance,
      });
      continue;
    }
    if (write.outcome === "already_attributed") {
      summary.alreadyAttributed += 1;
      await audit({
        ...base,
        decision: "already_attributed",
        matchedFilename: evaluation.filename,
        bestDistance: evaluation.bestDistance,
        secondBestDistance: evaluation.secondBestDistance,
      });
      continue;
    }

    summary.attributed += 1;
    await audit({
      ...base,
      decision: "attributed",
      matchedFilename: evaluation.filename,
      bestDistance: evaluation.bestDistance,
      secondBestDistance: evaluation.secondBestDistance,
    });
    if (deps.stampArtifact) {
      try {
        await deps.stampArtifact({
          postId: post.id,
          platform: post.platform,
          artifactFilename: evaluation.filename,
          artifactId: evaluation.artifactId,
          distance: evaluation.bestDistance,
          matchedAt: runAt,
        });
      } catch (error) {
        // The Supabase write already landed; a local stamp failure is
        // warn-only (features re-sync will simply miss the annotation).
        warn(`artifact stamp failed for ${evaluation.filename}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  await persistState();
  return summary;
}

/**
 * Self-improve loop, export side.
 *
 * Pure row-building + Supabase REST helpers shared by
 * scripts/sync-forge-features.ts (render_artifacts -> forge_artifact_features)
 * and scripts/pull-forge-weights.ts (forge_generation_weights -> local cache).
 *
 * HARD RULE (scheduler tick chain): production never blocks on Supabase.
 * Every network/API failure in this module is returned as a summary error
 * string for a console.warn — the calling scripts exit 0 on those. Only local
 * sqlite corruption may produce a nonzero exit, and that decision lives in
 * the scripts, not here.
 *
 * Deliberately runtime-light (no "server-only", no GENERATED_DIR modules) so
 * the node:test suite can import it directly.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { isPerceptualHashHex } from "@/lib/perceptualHash";

/** render_artifacts row projection (SELECT * mapped defensively — dev DBs may
 * predate additive columns like duration_sec/source_id/superseded_by). */
export type ForgeArtifactSourceRow = {
  id: string;
  variantId: string | null;
  companyId: string | null;
  pipeline: string | null;
  batchId: string | null;
  title: string | null;
  filePath: string;
  durationSec: number | null;
  qaStatus: string | null;
  gateScore: number | null;
  metadata: Record<string, unknown> | null;
  sourceId: string | null;
  supersededBy: string | null;
  /** Local registry row created_at — the render-registration time, exported
   * (as features.artifact_created_at) only alongside a phash. */
  createdAt: string | null;
  updatedAt: string | null;
};

/** video-worker jobs row projection (codex_video.sqlite). */
export type ForgeJobSourceRow = {
  id: string;
  pipeline: string | null;
  companyId: string | null;
  scriptJson: Record<string, unknown> | null;
  contractJson: Record<string, unknown> | null;
  selectedCharacterIds: string[] | null;
  remixSourceKey: string | null;
  batchDayKey: string | null;
};

/** One forge_artifact_features upsert payload row. */
export type ForgeFeatureRow = {
  artifact_filename: string;
  variant_id: string | null;
  company_id: string | null;
  pipeline: string | null;
  script_angle: string | null;
  hook_family: string | null;
  background_series: string | null;
  character_ids: string[] | null;
  duration_sec: number | null;
  remix_source_key: string | null;
  batch_day_key: string | null;
  features: Record<string, unknown>;
};

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function parseJsonRecord(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export function parseCharacterIds(raw: unknown): string[] | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return null;
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  const ids = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return ids.length > 0 ? ids : null;
}

export function artifactFilename(filePath: string): string {
  return path.basename(filePath);
}

/**
 * Exclusive generation-angle token. generate-scripts.ts contract variantIds
 * look like `xlsx-1035-g15-pricing-tricks` — the gNN token after the script
 * number is the generation angle ("g15"). Older workbooks used plain angle
 * slugs (`xlsx-042-late-market-signal`); fall back to the whole slug so those
 * rows still bucket into a stable dimension value. Repair suffixes
 * (`-repairN`) are stripped so repairs score with their parent angle.
 */
export function parseExclusiveScriptAngle(variantId: string | null | undefined): string | null {
  if (!variantId) return null;
  const match = /^xlsx-\d+-(.+)$/i.exec(variantId.trim());
  if (!match) return null;
  const slug = match[1].toLowerCase().replace(/-repair\d+$/, "");
  if (!slug) return null;
  const generated = /^(g\d+)(?:-|$)/.exec(slug);
  return generated ? generated[1] : slug;
}

const HOOK_FAMILY_KEYS = ["hookFamily", "hook_family", "hookType", "hook_type"] as const;
const BACKGROUND_SERIES_KEYS = ["backgroundSeries", "background_series", "backgroundSeriesId"] as const;

function firstStringKey(keys: readonly string[], sources: Array<Record<string, unknown> | null>): string | null {
  for (const source of sources) {
    if (!source) continue;
    for (const key of keys) {
      const value = stringOrNull(source[key]);
      if (value) return value;
    }
  }
  return null;
}

/** The persisted exclusive script_json shape (ExclusiveJobScript) is
 * {number, angle, script, variantId} — it has NO hook field today, so this
 * returns null for current jobs. The key scan exists so a future
 * generate-scripts.ts contract that stamps hookFamily/hookType starts
 * flowing without another sync change. */
export function extractHookFamily(...sources: Array<Record<string, unknown> | null>): string | null {
  return firstStringKey(HOOK_FAMILY_KEYS, sources);
}

/** No producer records a background series on artifacts or jobs today; the
 * key scan is forward-compat only (see extractHookFamily). */
export function extractBackgroundSeries(...sources: Array<Record<string, unknown> | null>): string | null {
  return firstStringKey(BACKGROUND_SERIES_KEYS, sources);
}

export type ForgeJobIndex = {
  byId: Map<string, ForgeJobSourceRow>;
  byVariantId: Map<string, ForgeJobSourceRow>;
};

export function buildJobIndex(rows: ForgeJobSourceRow[]): ForgeJobIndex {
  const byId = new Map<string, ForgeJobSourceRow>();
  const byVariantId = new Map<string, ForgeJobSourceRow>();
  for (const row of rows) {
    if (!row.id) continue;
    byId.set(row.id, row);
    const variantId = stringOrNull(row.scriptJson?.variantId);
    if (variantId && !byVariantId.has(variantId)) byVariantId.set(variantId, row);
  }
  return { byId, byVariantId };
}

/**
 * Artifact -> worker job linkage:
 * - Remix artifacts store the job id as metadata.workerJobId AND as their
 *   variant_id (remixArtifactSync.ts writes `variantId: jobId`).
 * - Exclusive artifacts carry the contract variantId; the job persists the
 *   same value inside script_json.variantId. Exclusive REPAIR artifacts
 *   append `-repairN` to the variantId while the job keeps the bare contract
 *   value, so the suffix is stripped for a fallback lookup — repairs then
 *   inherit character_ids/batch_day_key from their parent job.
 * - source_id is the last resort (remix source/root chains).
 */
export function matchJobForArtifact(
  artifact: Pick<ForgeArtifactSourceRow, "variantId" | "sourceId" | "metadata">,
  index: ForgeJobIndex,
): ForgeJobSourceRow | null {
  const workerJobId = stringOrNull(artifact.metadata?.workerJobId);
  if (workerJobId) {
    const byWorker = index.byId.get(workerJobId);
    if (byWorker) return byWorker;
  }
  if (artifact.variantId) {
    const byVariantJobId = index.byId.get(artifact.variantId);
    if (byVariantJobId) return byVariantJobId;
    const byVariant = index.byVariantId.get(artifact.variantId);
    if (byVariant) return byVariant;
    const repairParent = artifact.variantId.replace(/-repair\d+$/i, "");
    if (repairParent !== artifact.variantId) {
      const byRepairParent = index.byVariantId.get(repairParent) ?? index.byId.get(repairParent);
      if (byRepairParent) return byRepairParent;
    }
  }
  if (artifact.sourceId) {
    const bySource = index.byId.get(artifact.sourceId);
    if (bySource) return bySource;
  }
  return null;
}

/** The worker enforces plain `YYYY-MM-DD` batch_day_key values, but the
 * exclusive artifact batchId fallback is the batchKey (`dapital-2026-07-28`).
 * Normalize by extracting the trailing date so the dimension buckets one way. */
export function normalizeBatchDayKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = /(\d{4}-\d{2}-\d{2})$/.exec(raw.trim());
  return match ? match[1] : raw.trim() || null;
}

export function buildFeatureRow(
  artifact: ForgeArtifactSourceRow,
  job: ForgeJobSourceRow | null,
): ForgeFeatureRow {
  const pipeline = artifact.pipeline ?? job?.pipeline ?? null;
  const scriptAngle = pipeline === "exclusive"
    ? parseExclusiveScriptAngle(artifact.variantId) ??
      parseExclusiveScriptAngle(stringOrNull(job?.scriptJson?.variantId))
    : null;
  const features: Record<string, unknown> = {
    qa_status: artifact.qaStatus,
    gate_score: artifact.gateScore,
    title: artifact.title,
    artifact_id: artifact.id,
  };
  if (artifact.sourceId) features.source_id = artifact.sourceId;
  const scriptNumber = numberOrNull(artifact.metadata?.scriptNumber) ?? numberOrNull(job?.scriptJson?.number);
  if (scriptNumber !== null) features.script_number = scriptNumber;
  const angleText = stringOrNull(artifact.metadata?.angle) ?? stringOrNull(job?.scriptJson?.angle);
  if (angleText) features.angle_text = angleText;
  const contractDigest = stringOrNull(artifact.metadata?.contractDigest);
  if (contractDigest) features.contract_digest = contractDigest;
  const workerJobId = stringOrNull(artifact.metadata?.workerJobId) ?? (job ? job.id : null);
  if (workerJobId) features.worker_job_id = workerJobId;
  // Perceptual hashes stamped by sweep-artifact-phash.ts (auto-attribution).
  // Key names are the design contract the social-post matcher reads — keep
  // them verbatim. Absent metadata means the sweep flag is off: the exported
  // row is byte-identical to pre-phash builds. Values are validated as
  // 16-char hex here so a malformed jsonb value never reaches Supabase.
  const phash = stringOrNull(artifact.metadata?.phash);
  if (phash && isPerceptualHashHex(phash)) {
    features.phash = phash;
    // The matcher's temporal gate needs the artifact's render-registration
    // time; the Supabase row created_at is the SYNC export time, which can
    // trail a same-day post by a day+ and falsely reject true matches.
    // Emitted only alongside phash so pre-sweep rows stay byte-identical.
    const createdAt = stringOrNull(artifact.createdAt);
    if (createdAt) features.artifact_created_at = createdAt;
  }
  const phashCoverHex = stringOrNull(artifact.metadata?.phashCoverHex);
  if (phashCoverHex && isPerceptualHashHex(phashCoverHex)) features.phashCoverHex = phashCoverHex;

  return {
    artifact_filename: artifactFilename(artifact.filePath),
    variant_id: artifact.variantId,
    company_id: artifact.companyId ?? job?.companyId ?? null,
    pipeline,
    script_angle: scriptAngle,
    hook_family: extractHookFamily(job?.scriptJson ?? null, job?.contractJson ?? null, artifact.metadata),
    background_series: extractBackgroundSeries(artifact.metadata, job?.contractJson ?? null),
    character_ids: job?.selectedCharacterIds ?? null,
    duration_sec: artifact.durationSec,
    remix_source_key: job?.remixSourceKey ?? null,
    batch_day_key: normalizeBatchDayKey(job?.batchDayKey ?? artifact.batchId),
    features,
  };
}

export type SupabaseTarget = {
  url: string;
  serviceRoleKey: string;
  fetchImpl?: typeof fetch;
};

/** Values may contain '=' (JWTs); loadEnvFiles already splits on the first
 * '=', so plain process.env reads are correct here. The repo's existing
 * Supabase config (backgroundVideos.supabase.ts) reads
 * NEXT_PUBLIC_SUPABASE_URL, so accept it as a fallback — otherwise a VPS env
 * following that precedent would make these scripts warn-and-skip forever. */
export function resolveSupabaseTarget(env: NodeJS.ProcessEnv = process.env): SupabaseTarget | null {
  const url = (env.SUPABASE_URL?.trim() || env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "").replace(/\/+$/, "");
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceRoleKey) return null;
  return { url, serviceRoleKey };
}

function supabaseHeaders(target: SupabaseTarget): Record<string, string> {
  return {
    apikey: target.serviceRoleKey,
    Authorization: `Bearer ${target.serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

const SUPABASE_REQUEST_TIMEOUT_MS = 30_000;

export function chunkRows<T>(rows: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < rows.length; index += size) {
    chunks.push(rows.slice(index, index + size));
  }
  return chunks;
}

export type ForgeUpsertSummary = {
  exported: number;
  errors: string[];
  /** Rows Supabase deterministically rejected (4xx even row-by-row). These
   * are logged and dropped; the cursor may still advance past them because
   * retrying next tick would fail identically forever. */
  rejectedRows: number;
  /** True when any network-level or 5xx failure occurred — the retryable
   * class. The caller must NOT advance the incremental cursor when set. */
  transientFailure: boolean;
};

/**
 * The upsert PK is artifact_filename (basename), but file_path uniqueness in
 * the registry does not guarantee basename uniqueness (the reconciler indexes
 * GENERATED_RENDERS_DIR recursively; equal basenames can exist in different
 * directories). Two same-PK rows inside one Postgres upsert statement fail
 * the WHOLE statement with error 21000 — deterministically, every tick — so
 * dedupe first, keeping the newest updated_at (later input row wins ties;
 * callers feed rows ordered updated_at ASC).
 */
export function dedupeArtifactsByFilename(rows: ForgeArtifactSourceRow[]): ForgeArtifactSourceRow[] {
  const byFilename = new Map<string, ForgeArtifactSourceRow>();
  for (const row of rows) {
    const key = artifactFilename(row.filePath);
    const existing = byFilename.get(key);
    if (!existing || (row.updatedAt ?? "") >= (existing.updatedAt ?? "")) byFilename.set(key, row);
  }
  return [...byFilename.values()];
}

/** Consecutive thrown fetch failures (blackhole/timeout burn the full 30s
 * each) before abandoning the remaining batches for this tick. Re-export is
 * idempotent, so deferring the rest to the next tick is free — while serially
 * timing out on dozens of batches would stall the oneshot tick chain for the
 * whole outage. */
const MAX_CONSECUTIVE_NETWORK_FAILURES = 2;

/**
 * Batch upserts (Prefer: resolution=merge-duplicates, on_conflict PK).
 * - HTTP 5xx: record one error, keep going — transient, next tick retries.
 * - HTTP 4xx: deterministic rejection (poisoned row, statement-level PK
 *   clash). Retried row-by-row so one bad row cannot hold the other 199 —
 *   or the incremental cursor — hostage forever.
 * - Thrown fetch errors (refused/timeout): after
 *   MAX_CONSECUTIVE_NETWORK_FAILURES in a row the remaining batches are
 *   deferred to the next tick instead of serially burning 30s timeouts.
 */
export async function upsertFeatureRows(
  rows: ForgeFeatureRow[],
  target: SupabaseTarget,
  options: { batchSize?: number } = {},
): Promise<ForgeUpsertSummary> {
  const batchSize = options.batchSize ?? 200;
  const fetchImpl = target.fetchImpl ?? fetch;
  const endpoint = `${target.url}/rest/v1/forge_artifact_features?on_conflict=artifact_filename`;
  const summary: ForgeUpsertSummary = { exported: 0, errors: [], rejectedRows: 0, transientFailure: false };
  const post = (payload: ForgeFeatureRow[]) =>
    fetchImpl(endpoint, {
      method: "POST",
      headers: {
        ...supabaseHeaders(target),
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SUPABASE_REQUEST_TIMEOUT_MS),
    });
  const batches = chunkRows(rows, batchSize);
  let consecutiveNetworkFailures = 0;
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    try {
      const response = await post(batch);
      consecutiveNetworkFailures = 0;
      if (response.ok) {
        summary.exported += batch.length;
        continue;
      }
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      if (response.status >= 400 && response.status < 500) {
        summary.errors.push(
          `forge_artifact_features batch upsert HTTP ${response.status}, retrying per-row: ${detail}`,
        );
        for (const row of batch) {
          try {
            const rowResponse = await post([row]);
            if (rowResponse.ok) {
              summary.exported += 1;
              continue;
            }
            const rowDetail = (await rowResponse.text().catch(() => "")).slice(0, 300);
            if (rowResponse.status >= 500) summary.transientFailure = true;
            else summary.rejectedRows += 1;
            summary.errors.push(
              `forge_artifact_features row ${row.artifact_filename} HTTP ${rowResponse.status}: ${rowDetail}`,
            );
          } catch (error) {
            summary.transientFailure = true;
            summary.errors.push(
              `forge_artifact_features row ${row.artifact_filename} failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
        continue;
      }
      summary.transientFailure = true;
      summary.errors.push(`forge_artifact_features upsert HTTP ${response.status}: ${detail}`);
    } catch (error) {
      summary.transientFailure = true;
      consecutiveNetworkFailures += 1;
      summary.errors.push(
        `forge_artifact_features upsert failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (consecutiveNetworkFailures >= MAX_CONSECUTIVE_NETWORK_FAILURES && index + 1 < batches.length) {
        summary.errors.push(
          `aborting after ${consecutiveNetworkFailures} consecutive network failures; ` +
            `${batches.length - index - 1} batches deferred to the next tick`,
        );
        break;
      }
    }
  }
  return summary;
}

/** Paged full-table read (stable order so limit/offset pages don't tear).
 * maxPages bounds the loop: a misbehaving endpoint that always returns full
 * pages must not spin forever inside the scheduler tick chain (each page
 * carries its own 30s timeout, which would keep an unbounded loop alive
 * indefinitely). */
export async function fetchAllSupabaseRows(
  table: string,
  target: SupabaseTarget,
  options: { pageSize?: number; order?: string; maxPages?: number } = {},
): Promise<Record<string, unknown>[]> {
  const pageSize = options.pageSize ?? 1000;
  const maxPages = options.maxPages ?? 200;
  const fetchImpl = target.fetchImpl ?? fetch;
  const rows: Record<string, unknown>[] = [];
  let pages = 0;
  for (let offset = 0; ; offset += pageSize) {
    if (pages >= maxPages) {
      throw new Error(`${table} read exceeded ${maxPages} pages; aborting instead of looping forever`);
    }
    pages += 1;
    const order = options.order ?? "company_id.asc,dimension.asc,value.asc";
    const endpoint =
      `${target.url}/rest/v1/${table}?select=*&order=${encodeURIComponent(order)}&limit=${pageSize}&offset=${offset}`;
    const response = await fetchImpl(endpoint, {
      method: "GET",
      headers: supabaseHeaders(target),
      signal: AbortSignal.timeout(SUPABASE_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error(`${table} read HTTP ${response.status}: ${detail}`);
    }
    const page = await response.json() as unknown;
    if (!Array.isArray(page)) throw new Error(`${table} read returned a non-array page`);
    rows.push(...page as Record<string, unknown>[]);
    if (page.length < pageSize) return rows;
  }
}

/** {company_id: {dimension: {value: weight}}} */
export type GenerationWeightsCache = Record<string, Record<string, Record<string, number>>>;

export function buildWeightsCache(rows: Record<string, unknown>[]): GenerationWeightsCache {
  const cache: GenerationWeightsCache = {};
  for (const row of rows) {
    const companyId = stringOrNull(row.company_id);
    const dimension = stringOrNull(row.dimension);
    const value = stringOrNull(row.value);
    const weight = typeof row.weight === "number" ? row.weight : Number(row.weight);
    if (!companyId || !dimension || !value || !Number.isFinite(weight)) continue;
    ((cache[companyId] ??= {})[dimension] ??= {})[value] = weight;
  }
  return cache;
}

/** tmp+rename in the destination directory so the swap is atomic on the same
 * filesystem; readers never observe a torn cache. */
export async function writeFileAtomic(targetPath: string, contents: string): Promise<void> {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, contents, "utf8");
  await rename(tmpPath, targetPath);
}

export type WeightsRefreshSummary =
  | { rows: number; wrote: string }
  | { rows: number; kept_previous: true; errors: string[] };

/** Pull forge_generation_weights and swap the local cache. ANY failure —
 * network, API, even the local write — keeps the previous cache file
 * untouched and reports kept_previous (production reads the cache, never
 * Supabase). */
export async function refreshGenerationWeightsCache(
  target: SupabaseTarget,
  targetPath: string,
): Promise<WeightsRefreshSummary> {
  try {
    const rows = await fetchAllSupabaseRows("forge_generation_weights", target);
    const cache = buildWeightsCache(rows);
    await writeFileAtomic(targetPath, `${JSON.stringify(cache, null, 2)}\n`);
    return { rows: rows.length, wrote: targetPath };
  } catch (error) {
    return {
      rows: 0,
      kept_previous: true,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}

export type ForgeSyncState = { version: 1; lastUpdatedAt: string | null };

export async function readForgeSyncState(statePath: string): Promise<ForgeSyncState> {
  try {
    const raw = await readFile(statePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (record.version === 1) {
        return {
          version: 1,
          lastUpdatedAt: typeof record.lastUpdatedAt === "string" ? record.lastUpdatedAt : null,
        };
      }
    }
  } catch {
  }
  return { version: 1, lastUpdatedAt: null };
}

export async function writeForgeSyncState(statePath: string, state: ForgeSyncState): Promise<void> {
  await writeFileAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`);
}

/** Maps a raw `SELECT *` render_artifacts row; additive columns missing from
 * older dev DBs simply come through as null. */
export function mapArtifactRow(row: Record<string, unknown>): ForgeArtifactSourceRow | null {
  const id = stringOrNull(row.id);
  const filePath = stringOrNull(row.file_path);
  if (!id || !filePath) return null;
  return {
    id,
    variantId: stringOrNull(row.variant_id),
    companyId: stringOrNull(row.company_id),
    pipeline: stringOrNull(row.pipeline),
    batchId: stringOrNull(row.batch_id),
    title: stringOrNull(row.title),
    filePath,
    durationSec: numberOrNull(row.duration_sec),
    qaStatus: stringOrNull(row.qa_status),
    gateScore: numberOrNull(row.gate_score),
    metadata: parseJsonRecord(row.metadata_json),
    sourceId: stringOrNull(row.source_id),
    supersededBy: stringOrNull(row.superseded_by),
    createdAt: stringOrNull(row.created_at),
    updatedAt: stringOrNull(row.updated_at),
  };
}

export function mapJobRow(row: Record<string, unknown>): ForgeJobSourceRow | null {
  const id = stringOrNull(row.id);
  if (!id) return null;
  return {
    id,
    pipeline: stringOrNull(row.pipeline),
    companyId: stringOrNull(row.company_id),
    scriptJson: parseJsonRecord(row.script_json),
    contractJson: parseJsonRecord(row.contract_json),
    selectedCharacterIds: parseCharacterIds(row.selected_character_ids),
    remixSourceKey: stringOrNull(row.remix_source_key),
    batchDayKey: stringOrNull(row.batch_day_key),
  };
}

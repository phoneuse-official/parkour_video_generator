/**
 * sync-forge-features — exports one row per non-superseded render artifact
 * into Supabase forge_artifact_features (self-improve loop, feature side).
 *
 * Reads the render-artifacts registry and the video-worker jobs DB strictly
 * read-only (file: URI, mode=ro), joins artifacts to their producing job
 * (remix: metadata.workerJobId / variant_id == job id; exclusive: contract
 * variantId inside script_json), and upserts in batches of 200 keyed on
 * artifact_filename.
 *
 * Incremental by default via /data/parkourforge/runtime/forge-sync-state.json
 * (last exported artifact updated_at; --state=<path> overrides). --backfill
 * resweeps everything. Runs in the scheduler tick chain: Supabase failures
 * warn and exit 0 (production must never block on Supabase); only a local
 * artifacts-DB open/read failure exits nonzero.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import {
  FORGE_RPC_NOT_INSTALLED_WARNING,
  FORGE_UPSERT_RPC,
  FORGE_FEATURE_SCHEMA_VERSION,
  buildFeatureRow,
  buildJobIndex,
  dedupeArtifactsByFilename,
  mapArtifactRow,
  mapJobRow,
  matchJobForArtifact,
  probeForgeRpc,
  readForgeSyncState,
  resolveSupabaseTarget,
  shouldAdvanceSyncCursor,
  upsertFeatureRows,
  writeForgeSyncState,
  type ForgeArtifactSourceRow,
} from "@/lib/forgeFeatureSync";

type SqliteDatabase = {
  prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[] };
  close(): void;
};

function loadDatabaseSync(): new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase {
  const sqliteModule = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.("node:sqlite");
  const DatabaseSync =
    (sqliteModule as { DatabaseSync?: new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase } | undefined)?.DatabaseSync ??
    (createRequire(import.meta.url)("node:sqlite") as { DatabaseSync?: new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase }).DatabaseSync;
  if (!DatabaseSync) throw new Error("node:sqlite is required for the forge feature sync.");
  return DatabaseSync;
}

function openReadOnly(filePath: string): SqliteDatabase {
  const DatabaseSync = loadDatabaseSync();
  return new DatabaseSync(`file:${filePath}?mode=ro`, { readOnly: true });
}

function argValue(args: string[], flag: string): string | undefined {
  const prefixed = args.find((arg) => arg.startsWith(`${flag}=`));
  if (prefixed) return prefixed.slice(flag.length + 1);
  const index = args.indexOf(flag);
  if (index >= 0 && index + 1 < args.length && !args[index + 1].startsWith("--")) return args[index + 1];
  return undefined;
}

const DEFAULT_ARTIFACTS_DB = "/data/parkourforge/generated/history/render-artifacts.sqlite";
const DEFAULT_JOBS_DB = "/data/parkourforge/runtime/video-worker/codex_video.sqlite";
const DEFAULT_STATE_PATH = "/data/parkourforge/runtime/forge-sync-state.json";

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const args = process.argv.slice(2);
  const backfill = args.includes("--backfill");
  const artifactsDbPath = argValue(args, "--artifacts-db") ??
    process.env.RENDER_ARTIFACT_DB_PATH?.trim() ??
    DEFAULT_ARTIFACTS_DB;
  const jobsDbPath = argValue(args, "--jobs-db") ??
    (process.env.VIDEO_WORKER_RUNTIME_DIR?.trim()
      ? path.join(process.env.VIDEO_WORKER_RUNTIME_DIR.trim(), "codex_video.sqlite")
      : DEFAULT_JOBS_DB);
  const statePath = argValue(args, "--state") ??
    process.env.FORGE_SYNC_STATE_PATH?.trim() ??
    DEFAULT_STATE_PATH;

  const summary = { scanned: 0, exported: 0, skipped: 0, rejected: 0, errors: [] as string[] };
  // The artifacts registry is the authoritative local input: failure to read
  // it is the one condition allowed to exit nonzero (local DB corruption).
  let rawArtifacts: Record<string, unknown>[];
  const state = backfill
    ? {
      version: 1 as const,
      lastUpdatedAt: null,
      featureSchemaVersion: FORGE_FEATURE_SCHEMA_VERSION,
    }
    : await readForgeSyncState(statePath);
  const schemaBackfill = state.featureSchemaVersion !== FORGE_FEATURE_SCHEMA_VERSION;
  {
    const artifactsDb = openReadOnly(artifactsDbPath);
    try {
      rawArtifacts = state.lastUpdatedAt && !schemaBackfill
        // >= not >: rows sharing the cutoff timestamp re-export (idempotent
        // upsert) instead of being skippable forever on a timestamp tie.
        ? artifactsDb
          .prepare("SELECT * FROM render_artifacts WHERE updated_at >= ? ORDER BY updated_at ASC, id ASC")
          .all(state.lastUpdatedAt)
        : artifactsDb.prepare("SELECT * FROM render_artifacts ORDER BY updated_at ASC, id ASC").all();
    } finally {
      artifactsDb.close();
    }
  }

  // The jobs DB only enriches rows; when it is unreadable the export still
  // runs artifact-only so the feature loop keeps moving.
  let jobIndex = buildJobIndex([]);
  try {
    const jobsDb = openReadOnly(jobsDbPath);
    try {
      const jobRows = jobsDb.prepare("SELECT * FROM jobs").all();
      jobIndex = buildJobIndex(jobRows.map(mapJobRow).filter((row) => row !== null));
    } finally {
      jobsDb.close();
    }
  } catch (error) {
    console.warn(`forge-sync: jobs DB unavailable, exporting artifact-only rows: ${
      error instanceof Error ? error.message : String(error)
    }`);
  }

  // Superseded artifacts stop exporting here, but rows already upserted to
  // Supabase stay (intentional: the posted file was real and its post metrics
  // still count; scoring joins on posts, not on current registry liveness).
  const exportedArtifacts: ForgeArtifactSourceRow[] = [];
  for (const raw of rawArtifacts) {
    summary.scanned += 1;
    const artifact = mapArtifactRow(raw);
    if (!artifact || artifact.supersededBy || artifact.qaStatus === "superseded") {
      summary.skipped += 1;
      continue;
    }
    exportedArtifacts.push(artifact);
  }
  // The upsert PK is the basename; duplicate basenames in one statement make
  // Postgres reject the whole batch (21000), so keep only the newest per
  // filename (input is ordered updated_at ASC — later wins ties).
  const featureRows = dedupeArtifactsByFilename(exportedArtifacts)
    .map((artifact) => buildFeatureRow(artifact, matchJobForArtifact(artifact, jobIndex)));

  const target = resolveSupabaseTarget();
  if (!target) {
    // Not configured is not an outage: warn, keep the state untouched, exit 0.
    console.warn("forge-sync: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured; skipping export.");
    summary.errors.push("supabase target not configured");
    console.log(JSON.stringify(summary));
    return;
  }

  // The export writes through the forge_upsert_artifact_features RPC
  // (DB-side atomic jsonb merge of features; docs/selfimprove/forge-rpc.sql).
  // Pre-installation the probe 404s: warn clearly, keep the cursor untouched,
  // exit 0 — the scheduler tick chain must never break on a missing
  // migration. Probe errors (auth/network) defer the same way.
  if (featureRows.length > 0) {
    const probe = await probeForgeRpc(target, FORGE_UPSERT_RPC);
    if (probe.status !== "installed") {
      const message = probe.status === "missing"
        ? `${FORGE_UPSERT_RPC} ${FORGE_RPC_NOT_INSTALLED_WARNING}`
        : `${FORGE_UPSERT_RPC} probe failed (${probe.detail}); deferring export to the next tick`;
      console.warn(`forge-sync: ${message}`);
      summary.errors.push(message);
      console.log(JSON.stringify(summary));
      return;
    }
  }

  const upsert = await upsertFeatureRows(featureRows, target, { batchSize: 200 });
  summary.exported = upsert.exported;
  summary.rejected = upsert.rejectedRows;
  summary.errors.push(...upsert.errors);

  // Cursor advance keys on the FAILURE CLASS, not on errors.length: transient
  // failures (401/403/408/429, 5xx, network, aborted per-row fallback) freeze
  // the cursor so the next tick retries, while deterministic per-row
  // 400/409/422 rejections (already retried row-by-row above) must not wedge
  // the cursor forever — those rows are logged and dropped.
  if (shouldAdvanceSyncCursor(upsert) && (exportedArtifacts.length > 0 || schemaBackfill)) {
    const lastUpdatedAt = exportedArtifacts.reduce<string | null>(
      (max, artifact) => (artifact.updatedAt && (!max || artifact.updatedAt > max) ? artifact.updatedAt : max),
      state.lastUpdatedAt,
    );
    try {
      await writeForgeSyncState(statePath, {
        version: 1,
        lastUpdatedAt,
        featureSchemaVersion: FORGE_FEATURE_SCHEMA_VERSION,
      });
    } catch (error) {
      // A stale cursor only means re-export next tick; never fail the chain.
      console.warn(`forge-sync: could not persist sync state: ${
        error instanceof Error ? error.message : String(error)
      }`);
      summary.errors.push("sync state write failed");
    }
  }

  for (const message of summary.errors) console.warn(`forge-sync: ${message}`);
  console.log(JSON.stringify(summary));
  // HARD RULE: Supabase/network failures never propagate a nonzero exit.
  process.exitCode = 0;
}

void main().catch((error) => {
  // Reaching here means the local artifacts DB (or the runtime itself)
  // failed — the only sanctioned nonzero path.
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  console.log(JSON.stringify({ scanned: 0, exported: 0, skipped: 0, rejected: 0, errors: [String(error instanceof Error ? error.message : error)] }));
  process.exitCode = 1;
});

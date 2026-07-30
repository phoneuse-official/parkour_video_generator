/**
 * sweep-artifact-phash — stamps metadata.phash (64-bit dHash of the frame at
 * t=0.2s) onto render artifacts that don't have one yet (auto-attribution
 * design §2). When a `<stem>-cover.png` sits beside the render, its hash is
 * stamped as metadata.phashCoverHex too (exclusive posts thumbnail the cover,
 * not frame 0.2s). buildFeatureRow copies both into forge_artifact_features
 * .features on the next scheduled sync (the durable path); when Supabase is
 * configured, freshly stamped hashes are ALSO pushed immediately through the
 * forge_merge_features RPC (docs/selfimprove/forge-rpc.sql — DB-side atomic
 * jsonb merge; push failures are warn-only, the sync re-exports regardless).
 *
 * Flag-gated: exits 0 untouched unless PARKOURFORGE_PHASH_SWEEP=1. When the
 * RPC is not installed yet, warns "RPC not installed — run
 * docs/selfimprove/forge-rpc.sql" and exits 0 without breaking the tick chain.
 *
 * Cursor-less and idempotent: candidates are simply rows where
 * availability='available' AND superseded_by IS NULL AND metadata has no
 * phash, so a crashed run resumes for free. ffmpeg/stat failures skip, log,
 * and bump metadata.phashAttempts inside the same guarded write path; after
 * MAX_PHASH_ATTEMPTS the candidate predicate stops matching the row (poison
 * marker — a corrupt mp4 must not burn the 30s ffmpeg timeout every tick
 * forever, nor pin the newest-first LIMIT slots and starve the backlog).
 * Clearing metadata.phashAttempts re-enrolls a row manually.
 * Availability is NEVER changed here (the reconciler owns missing-marking):
 * every metadata write re-reads the row inside a transaction and merges ONLY
 * the phash keys onto the fresh copy — the up-to-60s hash window must not
 * resurrect concurrent reconciler/maintenance/QA writes (availability,
 * superseded_by, gate fields) from a stale in-memory row.
 *
 * Runs in the scheduler tick chain (ExecStartPost), so it mirrors the
 * process-cover-jobs I/O posture: tiny --limit (default 3) per tick — a bulk
 * ffmpeg sweep has previously saturated disk I/O on a rendering box. Only a
 * local artifacts-DB open/read failure exits nonzero.
 *
 *   --limit N   artifacts to hash this tick (default 3)
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { isDirectExecution } from "@/lib/_node/directExecution";
import { loadEnvFiles } from "@/lib/_node/loadEnv";
import {
  FORGE_MERGE_RPC,
  FORGE_RPC_NOT_INSTALLED_WARNING,
  mergeFeaturePatch,
  probeForgeRpc,
  resolveSupabaseTarget,
} from "@/lib/forgeFeatureSync";
import { computeImageDHash, isPerceptualHashHex } from "@/lib/perceptualHash";

const execFileAsync = promisify(execFile);

/** Same extract shape as renderArtifactPoster.grabFrame. t=0.2s (~frame 6 at
 * 30fps) is intentionally past the 1-frame opening cover on exclusive renders:
 * it hashes the actual opening composition, and works uniformly for remix
 * output. The cover PNG is hashed separately as phashCoverHex. */
const FRAME_SEEK_SEC = 0.2;
const FRAME_WIDTH = 480;
const FRAME_QUALITY = "4";
const EXTRACT_TIMEOUT_MS = 30_000;

/** Hash failures per artifact before the row is poisoned out of the candidate
 * predicate (metadata.phashAttempts >= this). Keeps a corrupt/truncated mp4
 * from taxing every scheduler tick with a full ffmpeg timeout indefinitely. */
export const MAX_PHASH_ATTEMPTS = 3;

type SqliteDatabase = {
  prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[] };
  close(): void;
};

function loadDatabaseSync(): new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase {
  const sqliteModule = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.("node:sqlite");
  const DatabaseSync =
    (sqliteModule as { DatabaseSync?: new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase } | undefined)?.DatabaseSync ??
    (createRequire(import.meta.url)("node:sqlite") as { DatabaseSync?: new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase }).DatabaseSync;
  if (!DatabaseSync) throw new Error("node:sqlite is required for the phash sweep.");
  return DatabaseSync;
}

function numericFlag(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(process.argv[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** `<dir>/<stem>-cover.png` — renderOneExclusiveVideo writes the cover beside
 * the final render under the scoped variant id, which is also the mp4 stem. */
export function coverPngPathFor(renderFilePath: string): string {
  const parsed = path.parse(renderFilePath);
  return path.join(parsed.dir, `${parsed.name}-cover.png`);
}

async function grabFrame(filePath: string, outPath: string): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-nostdin",
    "-v", "error",
    "-ss", FRAME_SEEK_SEC.toFixed(3),
    "-i", filePath,
    "-frames:v", "1",
    "-vf", `scale=${FRAME_WIDTH}:-2`,
    "-q:v", FRAME_QUALITY,
    "-y",
    outPath,
  ], { timeout: EXTRACT_TIMEOUT_MS });
  const info = await stat(outPath).catch(() => null);
  if (!info?.isFile() || info.size === 0) {
    throw new Error("frame extraction produced no file");
  }
}

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);

  const summary = {
    hashed: 0,
    coverHashed: 0,
    skipped: 0,
    remaining: 0,
    featurePatched: 0,
    featurePatchFailed: 0,
    firstFailures: [] as string[],
  };
  const log = () => console.log(JSON.stringify(summary, null, 2));

  if (process.env.PARKOURFORGE_PHASH_SWEEP?.trim() !== "1") {
    console.log(JSON.stringify({ skipped: "PARKOURFORGE_PHASH_SWEEP is not 1; sweep disabled" }));
    return;
  }

  // Availability check up front: a box without ffmpeg must skip cleanly, not
  // burn one ENOENT per artifact and log them as artifact failures.
  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 10_000 });
  } catch {
    console.warn("phash-sweep: ffmpeg unavailable; skipping this tick.");
    log();
    return;
  }

  // Supabase push path: freshly stamped hashes are ALSO patched into
  // forge_artifact_features.features through the forge_merge_features RPC
  // (docs/selfimprove/forge-rpc.sql — DB-side jsonb merge, atomic against the
  // exporter's upsert), so the matcher sees them without waiting for the next
  // scheduled sync. Local sqlite remains the durable source of truth: every
  // push failure is warn-only and the sync re-exports the keys regardless.
  // Pre-installation the probe 404s: warn with the documented string and exit
  // 0 so the scheduler tick chain never breaks on a missing migration. With
  // no Supabase target configured at all there is nothing to probe or push —
  // the sweep runs local-only (dev boxes).
  const target = resolveSupabaseTarget();
  let pushFeatures = false;
  if (target) {
    const probe = await probeForgeRpc(target, FORGE_MERGE_RPC);
    if (probe.status === "missing") {
      console.warn(`phash-sweep: ${FORGE_MERGE_RPC} ${FORGE_RPC_NOT_INSTALLED_WARNING}; skipping this tick.`);
      log();
      return;
    }
    if (probe.status === "installed") {
      pushFeatures = true;
    } else {
      console.warn(
        `phash-sweep: ${FORGE_MERGE_RPC} probe failed (${probe.detail}); ` +
          "hashing locally without the Supabase push this tick.",
      );
    }
  }

  const limit = numericFlag("--limit", 3);
  const {
    RENDER_ARTIFACT_DB_PATH,
    getRenderArtifact,
    upsertRenderArtifact,
    withRenderArtifactTransaction,
  } = await import("@/lib/renderArtifactStore");

  /** The ONLY write path of this script. Re-reads the row inside a
   * transaction and merges just the given metadata keys onto the FRESH copy;
   * skips (returns false) when the row was concurrently marked missing,
   * superseded, or already hashed. Never resurrects stale column values. */
  const mergeMetadataIfStillEligible = (
    id: string,
    metadataPatch: Record<string, unknown>,
  ): boolean =>
    withRenderArtifactTransaction(() => {
      const fresh = getRenderArtifact(id);
      if (!fresh || fresh.availability !== "available" || fresh.supersededBy) return false;
      if (isPerceptualHashHex(fresh.metadata.phash)) return false; // raced another run
      upsertRenderArtifact({
        ...fresh,
        metadata: { ...fresh.metadata, ...metadataPatch },
      });
      return true;
    });

  // Candidate select goes straight at the registry read-only (listRenderArtifacts
  // caps pages at 501 and cannot filter on metadata) — the design's NULL-phash
  // predicate is what makes the sweep cursor-less. Failure to open the local
  // registry is the one sanctioned nonzero exit (matches sync-forge-features).
  let candidateIds: string[];
  {
    const DatabaseSync = loadDatabaseSync();
    const db = new DatabaseSync(`file:${RENDER_ARTIFACT_DB_PATH}?mode=ro`, { readOnly: true });
    try {
      const predicate = `
        availability = 'available'
        AND superseded_by IS NULL
        AND json_extract(metadata_json, '$.phash') IS NULL
        AND COALESCE(json_extract(metadata_json, '$.phashAttempts'), 0) < ${MAX_PHASH_ATTEMPTS}
      `;
      // Newest first: the matcher only looks at recent posts, so fresh renders
      // must get hashes promptly; the backlog drains behind them.
      candidateIds = db.prepare(`
        SELECT id FROM render_artifacts
        WHERE ${predicate}
        ORDER BY updated_at DESC, id DESC
        LIMIT ?
      `).all(limit).map((row) => String(row.id));
      const remaining = db.prepare(`SELECT COUNT(*) AS n FROM render_artifacts WHERE ${predicate}`).all();
      summary.remaining = Number(remaining[0]?.n ?? 0);
    } finally {
      db.close();
    }
  }

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "phash-sweep-"));
  try {
    for (const [index, id] of candidateIds.entries()) {
      try {
        const artifact = getRenderArtifact(id);
        if (!artifact || artifact.availability !== "available" || artifact.supersededBy) continue;
        if (isPerceptualHashHex(artifact.metadata.phash)) continue; // raced another run

        const framePath = path.join(tempDir, `${index}.jpg`);
        await grabFrame(artifact.filePath, framePath);
        const phash = await computeImageDHash(await readFile(framePath));

        let phashCoverHex: string | undefined;
        const coverPath = coverPngPathFor(artifact.filePath);
        if (await stat(coverPath).then((info) => info.isFile() && info.size > 0).catch(() => false)) {
          // Cover failures must not lose the frame hash — hash what we can.
          phashCoverHex = await computeImageDHash(await readFile(coverPath)).catch(() => undefined);
        }

        // upsert bumps updated_at, so the incremental forge sync re-exports the
        // row (features.phash) on its next scheduled run — no backfill needed.
        // Fresh-read merge: the hash window above is up to ~60s and the
        // reconciler/maintenance/QA writers run concurrently.
        const written = mergeMetadataIfStillEligible(id, {
          phash,
          ...(phashCoverHex ? { phashCoverHex } : {}),
        });
        if (!written) {
          summary.skipped += 1;
          continue;
        }
        summary.hashed += 1;
        summary.remaining = Math.max(0, summary.remaining - 1);
        if (phashCoverHex) summary.coverHashed += 1;

        if (pushFeatures && target) {
          // Same key contract as buildFeatureRow: artifact_created_at rides
          // only alongside phash (always present in this patch) so the
          // matcher's temporal gate gets the render-registration time, not
          // the sync export time. Failures are warn-only — the scheduled
          // sync re-exports these keys from local metadata either way.
          const patchOutcome = await mergeFeaturePatch(target, path.basename(artifact.filePath), {
            phash,
            ...(phashCoverHex ? { phashCoverHex } : {}),
            ...(artifact.createdAt ? { artifact_created_at: artifact.createdAt } : {}),
          });
          if (patchOutcome.outcome === "merged") {
            summary.featurePatched += 1;
          } else {
            summary.featurePatchFailed += 1;
            console.warn(
              `phash-sweep: features push ${patchOutcome.outcome} for ${path.basename(artifact.filePath)}: ` +
                `${patchOutcome.detail}`,
            );
          }
        }
      } catch (error) {
        // Skip and log; never mark missing (the reconciler owns availability).
        // Bump the attempt counter through the same guarded merge so a row
        // that fails MAX_PHASH_ATTEMPTS times drops out of the candidate
        // predicate instead of burning the ffmpeg timeout every tick forever.
        summary.skipped += 1;
        const message = error instanceof Error ? error.message : String(error);
        if (summary.firstFailures.length < 5) summary.firstFailures.push(`${id}: ${message}`);
        try {
          const fresh = getRenderArtifact(id);
          const priorAttempts = Number(fresh?.metadata.phashAttempts);
          const attempts = (Number.isFinite(priorAttempts) && priorAttempts > 0 ? priorAttempts : 0) + 1;
          mergeMetadataIfStillEligible(id, {
            phashAttempts: attempts,
            phashLastError: message.slice(0, 300),
          });
        } catch {
          // The attempt stamp is best-effort; the primary failure is already logged.
        }
      }
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }

  for (const failure of summary.firstFailures) console.warn(`phash-sweep: ${failure}`);
  log();
}

if (isDirectExecution(import.meta.url)) {
  void main().catch((error) => {
    // Reaching here means the local artifacts DB (or the runtime itself)
    // failed — the only sanctioned nonzero path.
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exitCode = 1;
  });
}

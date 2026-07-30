/**
 * match-post-attribution — auto-attribution matcher (self-improve loop).
 *
 * Runs on the VPS from its OWN systemd timer unit (every ~30 min), NEVER in
 * the render-scheduler tick chain — network I/O must not delay render ticks.
 *
 * Per run: pull unattributed enterprise_social_posts (thumbnail present,
 * inside the attribution window, capped at 25), download each thumbnail
 * (5 MB cap, 10 s timeout), dHash it, match against forge_artifact_features
 * rows carrying features.phash / features.phashCoverHex, and — only when the
 * distance threshold, distinct-basename margin, and temporal gate ALL pass —
 * PATCH original_video_filename with an `is.null` predicate (idempotent,
 * race-safe; the DB trigger owns variant tagging). Every decision is appended
 * to the JSONL audit log; accepted matches additionally stamp
 * metadata.autoAttribution on the winning local artifact so it flows into
 * features on the next scheduled sync.
 *
 * HARD RULES:
 * - Default-off: without PARKOURFORGE_AUTO_ATTRIBUTION=1 this script does
 *   nothing and exits 0 (byte-identical production behavior).
 * - Network/Supabase failures NEVER produce a nonzero exit; they are summary
 *   errors. Only an unexpected local runtime failure may exit 1.
 * - raw_payload duration is never read (unreliable per contract).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { resolveSupabaseTarget } from "@/lib/forgeFeatureSync";
import { computeImageDHash } from "@/lib/perceptualHash";
import {
  appendAuditLine,
  readAttributionState,
  resolveAttributionConfig,
  runAttributionSweep,
  writeAttributionState,
  type AcceptedAttribution,
  type AttributionAuditEntry,
} from "@/lib/postAttribution";

function argValue(args: string[], flag: string): string | undefined {
  const prefixed = args.find((arg) => arg.startsWith(`${flag}=`));
  if (prefixed) return prefixed.slice(flag.length + 1);
  const index = args.indexOf(flag);
  if (index >= 0 && index + 1 < args.length && !args[index + 1].startsWith("--")) return args[index + 1];
  return undefined;
}

/** Stamps metadata.autoAttribution on the local artifact. renderArtifactStore
 * is imported lazily so the flag-off path (and any Supabase-only failure
 * path) never touches the artifacts sqlite or GENERATED dirs. */
async function stampArtifactMetadata(match: AcceptedAttribution): Promise<void> {
  if (!match.artifactId) return;
  const store = await import("@/lib/renderArtifactStore");
  // Fresh read inside a transaction: an upsert from a stale row would
  // resurrect availability/superseded/gate columns that the reconciler or
  // maintenance changed concurrently (same TOCTOU class the phash sweep
  // guards against). Only the autoAttribution metadata key is merged.
  store.withRenderArtifactTransaction(() => {
    const artifact = store.getRenderArtifact(match.artifactId as string);
    if (!artifact) return;
    store.upsertRenderArtifact({
      ...artifact,
      metadata: {
        ...artifact.metadata,
        autoAttribution: {
          postId: match.postId,
          platform: match.platform,
          distance: match.distance,
          matchedAt: match.matchedAt,
        },
      },
    });
  });
}

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const args = process.argv.slice(2);

  const config = resolveAttributionConfig(process.env);
  if (!config.enabled) {
    // Default-off: unset (or any value other than "1") is a silent no-op.
    console.log(JSON.stringify({ skipped: true, reason: "PARKOURFORGE_AUTO_ATTRIBUTION not enabled" }));
    return;
  }
  const auditLogPath = argValue(args, "--audit-log") ?? config.auditLogPath;

  const target = resolveSupabaseTarget();
  if (!target) {
    // Not configured is not an outage: warn and exit 0.
    console.warn("match-attribution: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured; skipping run.");
    console.log(JSON.stringify({ skipped: true, reason: "supabase target not configured" }));
    return;
  }

  const summary = await runAttributionSweep({
    target,
    config,
    hashImage: (bytes) => computeImageDHash(bytes),
    stampArtifact: stampArtifactMetadata,
    appendAudit: (entry: AttributionAuditEntry) => appendAuditLine(auditLogPath, entry),
    // Negative cache: rejected posts cool down before their thumbnails are
    // re-downloaded (resolveAttributionConfig.retryCooldownMinutes).
    loadState: () => readAttributionState(config.statePath),
    saveState: (state) => writeAttributionState(config.statePath, state),
  });

  for (const message of summary.errors) console.warn(`match-attribution: ${message}`);
  console.log(JSON.stringify(summary));
  // HARD RULE: network/Supabase failures never propagate a nonzero exit —
  // runAttributionSweep converts them all into summary errors.
  process.exitCode = 0;
}

void main().catch((error) => {
  // Reaching here means the local runtime itself failed (sweep + config
  // resolution swallow every network failure) — the only nonzero path.
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  console.log(JSON.stringify({
    scannedPosts: 0,
    attributed: 0,
    alreadyAttributed: 0,
    ambiguous: 0,
    skipped: 0,
    cooldownSkipped: 0,
    writeFailed: 0,
    errors: [String(error instanceof Error ? error.message : error)],
  }));
  process.exitCode = 1;
});

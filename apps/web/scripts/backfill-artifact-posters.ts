/**
 * Give every Library artifact a poster frame and a duration.
 *
 * `cover_path` and `duration_sec` have always been columns on render_artifacts
 * but nothing ever wrote them, so the Library had no frame of any video to show.
 * This walks the store, probes each file once and extracts a still.
 *
 * Ordering is deliberate: one representative per batch first, so the Library
 * lights up after the first pass instead of after the last file. Re-running is
 * cheap — an artifact that already has a readable poster is skipped.
 *
 * Dry run by default; pass --apply to write. --limit N bounds a trial run,
 * --force re-extracts posters that already exist.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";

function numericFlag(name: string): number | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = Number(process.argv[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const apply = process.argv.includes("--apply");
  const force = process.argv.includes("--force");
  const limit = numericFlag("--limit");

  const { extractArtifactPoster, probeArtifactMedia, artifactPosterPath } =
    await import("@/lib/renderArtifactPoster");
  const { listRenderArtifacts, upsertRenderArtifact } = await import("@/lib/renderArtifactStore");

  const artifacts = listRenderArtifacts({ limit: 100_000 })
    .filter((artifact) => artifact.availability === "available" && !artifact.supersededBy);

  // One representative per batch first — the Library shows batch cards, so this
  // ordering makes the visible surface complete long before the tail finishes.
  const seenGroups = new Set<string>();
  const representatives: typeof artifacts = [];
  const rest: typeof artifacts = [];
  for (const artifact of artifacts) {
    const key = `${artifact.pipeline}:${artifact.sourceKey || artifact.groupId}`;
    if (seenGroups.has(key)) rest.push(artifact);
    else {
      seenGroups.add(key);
      representatives.push(artifact);
    }
  }
  const ordered = [...representatives, ...rest];
  const targets = ordered.filter((artifact) =>
    force || !artifact.coverPath || artifact.durationSec === undefined);
  const work = limit ? targets.slice(0, limit) : targets;

  console.log(JSON.stringify({
    artifacts: artifacts.length,
    batches: representatives.length,
    needingWork: targets.length,
    thisRun: work.length,
    apply,
    force,
  }, null, 2));
  if (!apply) {
    console.log("DRY RUN — pass --apply to write");
    return;
  }

  const dimensions = new Map<string, number>();
  let posters = 0;
  let durations = 0;
  const failures: string[] = [];

  for (const [index, artifact] of work.entries()) {
    try {
      // A row can be marked available while the file has since gone; that is a
      // reconciler concern, not a reason to abort the whole backfill.
      const info = await stat(artifact.filePath).catch(() => null);
      if (!info?.isFile()) {
        failures.push(`${artifact.id}: file missing`);
        continue;
      }
      const probe = artifact.durationSec === undefined || force
        ? await probeArtifactMedia(artifact.filePath)
        : { durationSec: artifact.durationSec };
      if (probe.width && probe.height) {
        const ratio = `${probe.width}x${probe.height}`;
        dimensions.set(ratio, (dimensions.get(ratio) ?? 0) + 1);
      }
      const coverPath = await extractArtifactPoster({
        artifactId: artifact.id,
        filePath: artifact.filePath,
        durationSec: probe.durationSec,
        force,
      });
      upsertRenderArtifact({
        ...artifact,
        coverPath,
        durationSec: probe.durationSec ?? artifact.durationSec,
      });
      posters += 1;
      if (probe.durationSec !== undefined) durations += 1;
    } catch (error) {
      failures.push(`${artifact.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if ((index + 1) % 50 === 0) {
      console.log(`  ${index + 1}/${work.length} — ${posters} posters, ${failures.length} failed`);
    }
  }

  console.log(JSON.stringify({
    posters,
    durations,
    dimensions: Object.fromEntries([...dimensions].sort((left, right) => right[1] - left[1])),
    failures: failures.length,
    firstFailures: failures.slice(0, 10),
    coversAt: artifactPosterPath("example").replace(/example\.jpg$/, ""),
  }, null, 2));
  process.exitCode = failures.length > 0 && posters === 0 ? 1 : 0;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

/**
 * Extract the representative cover for deliveries that have asked for one.
 *
 * Runs outside the request path, one file at a time, a few per tick. That
 * shape is the point: a bulk sweep of every artifact saturated disk I/O badly
 * enough that /api/library/renders took over a minute while it ran, on a box
 * that was also rendering. Indexing only ever enqueues a row; extraction
 * happens here, slowly, and a delivery without a cover yet simply shows a
 * placeholder.
 *
 *   --limit N   how many deliveries to process this tick (default 5)
 *   --stats     report the queue and exit
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";

function numericFlag(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(process.argv[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);

  const {
    listPendingRenderCoverJobs,
    completeRenderCoverJob,
    failRenderCoverJob,
    getRenderCoverJobStats,
    getRenderArtifact,
    upsertRenderArtifact,
  } = await import("@/lib/renderArtifactStore");

  if (process.argv.includes("--stats")) {
    console.log(JSON.stringify(getRenderCoverJobStats(), null, 2));
    return;
  }

  const { extractArtifactPoster, probeArtifactMedia } = await import("@/lib/renderArtifactPoster");
  const jobs = listPendingRenderCoverJobs(numericFlag("--limit", 5));
  let done = 0;
  const failures: string[] = [];

  for (const job of jobs) {
    try {
      const artifact = getRenderArtifact(job.artifactId);
      if (!artifact) throw new Error(`artifact ${job.artifactId} is gone`);
      if (artifact.availability === "missing") throw new Error("artifact file is missing");

      const probe = artifact.durationSec === undefined
        ? await probeArtifactMedia(artifact.filePath)
        : { durationSec: artifact.durationSec };
      const coverPath = await extractArtifactPoster({
        artifactId: artifact.id,
        filePath: artifact.filePath,
        durationSec: probe.durationSec,
      });
      upsertRenderArtifact({
        ...artifact,
        coverPath,
        durationSec: probe.durationSec ?? artifact.durationSec,
      });
      completeRenderCoverJob(job.deliveryId);
      done += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Never throws onward: one unreadable file must not stop the tick, and
      // the job stays pending until it runs out of attempts.
      failRenderCoverJob(job.deliveryId, message);
      failures.push(`${job.deliveryId}: ${message}`);
    }
  }

  console.log(JSON.stringify({
    claimed: jobs.length,
    covered: done,
    failed: failures.length,
    firstFailures: failures.slice(0, 5),
    queue: getRenderCoverJobStats(),
  }, null, 2));
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

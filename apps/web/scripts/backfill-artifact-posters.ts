/**
 * Queue one representative cover for every delivery that does not have one.
 *
 * This is intentionally only a migration/enqueue utility. It never probes a
 * video or runs ffmpeg; `process-cover-jobs.ts` is the sole extraction path and
 * keeps that I/O bounded to one delivery at a time.
 *
 * Dry run by default; pass --apply to enqueue. --limit N bounds a trial run.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import type { RenderArtifact } from "@/lib/renderArtifactStore";

function numericFlag(name: string): number | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = Number(process.argv[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function deliveryId(artifact: RenderArtifact): string {
  if (artifact.deliveryRootId) return artifact.deliveryRootId;
  if (artifact.pipeline === "exclusive" && artifact.batchId) return artifact.batchId;
  return artifact.groupId;
}

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const apply = process.argv.includes("--apply");
  const limit = numericFlag("--limit");
  const {
    enqueueRenderCoverJob,
    getRenderDelivery,
    listRenderArtifacts,
  } = await import("@/lib/renderArtifactStore");

  const representatives = new Map<string, RenderArtifact>();
  for (const artifact of listRenderArtifacts({ limit: 100_000 })) {
    if (artifact.availability !== "available" || artifact.supersededBy) continue;
    const id = deliveryId(artifact);
    if (!representatives.has(id)) representatives.set(id, artifact);
  }
  const missing = [...representatives]
    .filter(([id]) => !getRenderDelivery(id)?.coverPath);
  const work = limit ? missing.slice(0, limit) : missing;

  console.log(JSON.stringify({
    deliveries: representatives.size,
    missingCovers: missing.length,
    thisRun: work.length,
    apply,
  }, null, 2));
  if (!apply) {
    console.log("DRY RUN — pass --apply to enqueue");
    return;
  }

  for (const [id, artifact] of work) {
    enqueueRenderCoverJob({
      deliveryId: id,
      artifactId: artifact.id,
      pipeline: artifact.pipeline,
      sourceKey: artifact.sourceKey,
    });
  }
  console.log(JSON.stringify({ enqueued: work.length }, null, 2));
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

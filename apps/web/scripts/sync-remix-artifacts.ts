import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const scheduled = process.argv.slice(2).includes("--scheduled");
  const { enableRemixArtifactAutoSync, syncRemixArtifactsFromWorker } = await import("@/lib/remixArtifactSync");
  // Manual execution is the explicit rollout/bootstrap command and keeps its
  // historical force+enable behavior. The systemd sweep must respect the
  // auto-sync marker so operators can stop imports without editing a unit.
  const summary = await syncRemixArtifactsFromWorker({ force: !scheduled });
  if (!scheduled && summary.errors.length === 0 && summary.eligible > 0) {
    await enableRemixArtifactAutoSync();
  } else if (!scheduled && summary.errors.length === 0) {
    summary.errors.push("No completed Remix outputs were eligible; auto-sync marker was not enabled.");
  }
  console.log(JSON.stringify({
    mode: scheduled ? "scheduled" : "bootstrap",
    scanned: summary.scanned,
    eligible: summary.eligible,
    indexed: summary.indexed,
    unchanged: summary.unchanged,
    skipped: summary.skipped,
    errors: summary.errors,
  }, null, 2));
  process.exitCode = summary.errors.length > 0 ? 1 : 0;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

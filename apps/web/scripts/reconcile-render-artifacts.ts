import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const { reconcileRenderArtifacts } = await import("@/lib/renderArtifactReconciler");
  const summary = await reconcileRenderArtifacts();
  console.log(JSON.stringify({
    scanned: summary.scanned,
    indexed: summary.indexed,
    unchanged: summary.unchanged,
    pass: summary.pass,
    repair: summary.repair,
    fail: summary.fail,
    unscored: summary.unscored,
    superseded: summary.superseded,
    errors: summary.errors,
  }, null, 2));
  process.exitCode = summary.errors.length > 0 ? 1 : 0;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

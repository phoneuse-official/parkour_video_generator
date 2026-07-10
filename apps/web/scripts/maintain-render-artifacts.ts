import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";

const APPLY_NOTICE = "Before --apply: stop every artifact writer and create a verified SQLite backup.";

async function main(): Promise<void> {
  const flags = process.argv.slice(2);
  const unknown = flags.filter((flag) => flag !== "--apply");
  if (unknown.length > 0) {
    console.error(`Unknown argument(s): ${unknown.join(", ")}. Only --apply is supported.`);
    process.exitCode = 2;
    return;
  }

  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const { applyRenderArtifactMaintenance, planRenderArtifactMaintenance } = await import(
    "@/lib/renderArtifactMaintenance"
  );
  const plan = planRenderArtifactMaintenance();
  if (!plan.safeToApply) {
    console.error(JSON.stringify({ mode: "blocked", applyNotice: APPLY_NOTICE, plan }, null, 2));
    process.exitCode = 2;
  } else if (!flags.includes("--apply")) {
    console.log(JSON.stringify({ mode: "dry-run", applyNotice: APPLY_NOTICE, plan }, null, 2));
  } else {
    console.error(APPLY_NOTICE);
    const result = applyRenderArtifactMaintenance(plan);
    console.log(JSON.stringify({ mode: "applied", applyNotice: APPLY_NOTICE, ...result }, null, 2));
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

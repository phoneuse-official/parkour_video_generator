import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";

async function main(): Promise<void> {
  const flags = process.argv.slice(2);
  if (flags.some((flag) => flag !== "--check") || flags.filter((flag) => flag === "--check").length > 1) {
    console.error(`Unknown argument(s): ${flags.join(", ")}. Supported option: --check.`);
    process.exitCode = 2;
    return;
  }

  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const { checkAuthoritativeDatabases, migrateAndCheckAuthoritativeDatabases } = await import(
    "@/lib/_node/authoritativeDatabaseSchemas"
  );
  const report = flags.includes("--check")
    ? checkAuthoritativeDatabases()
    : migrateAndCheckAuthoritativeDatabases();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ok ? 0 : 1;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

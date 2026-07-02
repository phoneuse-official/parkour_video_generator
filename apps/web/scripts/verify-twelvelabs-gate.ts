/**
 * Runs the Twelve Labs final semantic gate on a rendered MP4 from the CLI.
 *
 * Usage (react-server condition required — lib/generatedPaths imports server-only):
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/verify-twelvelabs-gate.ts \
 *     --company dapital --variant xlsx-022-... [--scope production|smoke] [--force]
 *   # or with explicit files (bypasses GENERATED_DIR resolution):
 *   ... --company dapital --variant my-check --video /path/to/final.mp4 --props /path/to/props.json
 *
 * Spends one paid analyze call unless a matching sidecar cache exists.
 */
import { readFile } from "node:fs/promises";

import type { CompanyId } from "@/config/brand";
import { isTwelveLabsConfigured, resolveTwelveLabsGateConfig } from "@/lib/_node/twelveLabsConfig";
import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { evaluateTwelveLabsGate, runTwelveLabsFinalGate } from "@/lib/twelveLabsFinalGate";
import type { MainCompositionInputProps } from "@/lib/types";

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<number> {
  await loadEnvFiles();
  if (!isTwelveLabsConfigured()) {
    console.error("TWELVELABS_API_KEY is not configured in .env/.env.local.");
    return 1;
  }
  const companyId = argValue("--company") as CompanyId | undefined;
  const variantId = argValue("--variant");
  if (!companyId || !variantId) {
    console.error("Required: --company <companyId> --variant <variantId>");
    return 1;
  }
  const propsPath = argValue("--props");
  let inputProps: MainCompositionInputProps | undefined;
  if (propsPath) {
    inputProps = JSON.parse(await readFile(propsPath, "utf8")) as MainCompositionInputProps;
  }

  const config = resolveTwelveLabsGateConfig();
  console.log(`Gate config: model=${config.model} mode=${config.mode} minScore=${config.minScore}`);
  console.log("Running gate (transcode + analyze can take a few minutes)...");
  const startedAt = Date.now();
  const report = await runTwelveLabsFinalGate({
    companyId,
    variantId,
    scope: argValue("--scope") === "smoke" ? "smoke" : "production",
    videoPath: argValue("--video"),
    inputProps,
    force: process.argv.includes("--force"),
  });
  console.log(`Finished in ${Math.round((Date.now() - startedAt) / 1000)}s.`);
  console.log(JSON.stringify(report, null, 2));

  const evaluation = evaluateTwelveLabsGate(report, config);
  for (const note of evaluation.notes) {
    console.log(`note: ${note}`);
  }
  console.log(`veto (${config.mode} mode): ${evaluation.veto}`);
  return report.status === "completed" ? 0 : 2;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  },
);

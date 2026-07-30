/**
 * pull-forge-weights — refreshes the local generation-weights cache from
 * Supabase forge_generation_weights (self-improve loop, consumption side).
 *
 * Writes /data/parkourforge/runtime/generation-weights.json (tmp+rename, so
 * the swap is atomic) shaped {company_id: {dimension: {value: weight}}}.
 * Generators read ONLY this cache. Any failure — network, API, or the write
 * itself — keeps the previous cache file untouched and exits 0: this runs in
 * the scheduler tick chain and production must never block on Supabase.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { refreshGenerationWeightsCache, resolveSupabaseTarget } from "@/lib/forgeFeatureSync";

const DEFAULT_CACHE_PATH = "/data/parkourforge/runtime/generation-weights.json";

function argValue(args: string[], flag: string): string | undefined {
  const prefixed = args.find((arg) => arg.startsWith(`${flag}=`));
  if (prefixed) return prefixed.slice(flag.length + 1);
  const index = args.indexOf(flag);
  if (index >= 0 && index + 1 < args.length && !args[index + 1].startsWith("--")) return args[index + 1];
  return undefined;
}

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const args = process.argv.slice(2);
  const cachePath = argValue(args, "--out") ??
    process.env.FORGE_WEIGHTS_CACHE_PATH?.trim() ??
    DEFAULT_CACHE_PATH;

  const target = resolveSupabaseTarget();
  if (!target) {
    console.warn("forge-weights: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured; keeping previous cache.");
    console.log(JSON.stringify({ rows: 0, kept_previous: true, errors: ["supabase target not configured"] }));
    return;
  }

  const summary = await refreshGenerationWeightsCache(target, cachePath);
  if ("kept_previous" in summary) {
    for (const message of summary.errors) console.warn(`forge-weights: ${message}`);
  }
  console.log(JSON.stringify(summary));
  process.exitCode = 0;
}

void main().catch((error) => {
  // Never break the tick chain: even unexpected failures keep the previous
  // cache and exit 0.
  console.warn(error instanceof Error ? error.stack || error.message : String(error));
  console.log(JSON.stringify({ rows: 0, kept_previous: true, errors: [String(error instanceof Error ? error.message : error)] }));
  process.exitCode = 0;
});

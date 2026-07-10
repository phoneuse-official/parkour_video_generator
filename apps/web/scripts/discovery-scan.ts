import type { DiscoveryPlatform } from "@/lib/discovery/types";
import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";

function parseProviders(argv: string[]): DiscoveryPlatform[] | undefined {
  const value = argv.find((arg) => arg.startsWith("--providers="))?.split("=")[1];
  if (!value) {
    return undefined;
  }
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is DiscoveryPlatform =>
      item === "web" || item === "instagram" || item === "reddit" || item === "x" || item === "linkedin",
    );
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const resetQueue = process.argv.includes("--reset");
  const baseUrl =
    process.env.DISCOVERY_BASE_URL ??
    process.env.AUTO_PRODUCE_BASE_URL ??
    "http://localhost:3000";
  const response = await fetch(new URL("/api/discovery/scan", baseUrl), {
    method: "POST",
    headers: internalWorkerProxyHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      providers: parseProviders(process.argv.slice(2))?.join(","),
      dryRun,
      resetQueue,
    }),
  });
  const summary = await response.json();
  if (!response.ok) {
    throw new Error(summary.error ?? `HTTP ${response.status}`);
  }
  console.log(JSON.stringify(summary, null, 2));
  process.exit(summary.locked ? 2 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

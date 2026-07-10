#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getProductionJob, setProductionRenderPaused } from "@/lib/productionQueue";
import { loadEnvFiles } from "@/lib/_node/loadEnv";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const jobId = args.find((arg) => arg.startsWith("--job-id="))?.slice("--job-id=".length);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  await loadEnvFiles(WEB_ROOT);
  if (!jobId) throw new Error("--job-id is required.");
  const current = getProductionJob(jobId);
  if (!current) throw new Error(`Production job not found: ${jobId}`);
  if (current.status !== "running") return;

  setProductionRenderPaused(jobId, false);
  let stopping = false;
  const pauseBeforeExit = () => {
    if (stopping) return;
    stopping = true;
    setProductionRenderPaused(jobId, true);
  };
  process.once("SIGTERM", () => {
    pauseBeforeExit();
    process.exit(143);
  });
  process.once("SIGINT", () => {
    pauseBeforeExit();
    process.exit(130);
  });

  while (!stopping) {
    const job = getProductionJob(jobId);
    if (!job || job.status !== "running") return;
    await sleep(10_000);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

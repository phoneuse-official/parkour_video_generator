#!/usr/bin/env node

import { loadEnvFiles } from "../lib/_node/loadEnv";
import { processOneExclusiveTwelveLabsSample } from "../lib/exclusiveTwelveLabsSampling";

async function main() {
  await loadEnvFiles();

  const result = await processOneExclusiveTwelveLabsSample();
  if (!result.processed) {
    console.log("Twelve Labs sample queue is empty.");
  } else {
    console.log(JSON.stringify({
      variantId: result.job?.variantId,
      reason: result.job?.reason,
      attempts: result.job?.attempts,
      status: result.report?.status ?? "failed-before-analysis",
      decision: result.report?.decision,
      score: result.report?.publishScore,
    }));
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

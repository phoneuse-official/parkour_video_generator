import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

const repositoryRoot = path.resolve(import.meta.dirname, "../../..");

async function source(relativePath: string): Promise<string> {
  return readFile(path.join(repositoryRoot, relativePath), "utf8");
}

describe("Remix artifact background boundary", () => {
  it("keeps Library request handlers free of Worker artifact synchronization", async () => {
    const requestPathFiles = [
      "apps/web/lib/libraryRenders.ts",
      "apps/web/lib/libraryBundles.ts",
      "apps/web/app/api/library/file/remix/[jobId]/route.ts",
      "apps/web/app/api/library/remix-sync/route.ts",
    ];
    for (const relativePath of requestPathFiles) {
      assert.doesNotMatch(
        await source(relativePath),
        /\bsyncRemixArtifact(?:sFromWorker|FromWorkerJob)\b/,
        `${relativePath} must read only from the artifact authority`,
      );
    }
  });

  it("runs scheduled import in the low-I/O singleton scheduler and respects the rollout switch", async () => {
    const unit = await source("deploy/systemd/parkourforge-render-scheduler.service");
    assert.match(unit, /^Type=oneshot$/m);
    assert.match(
      unit,
      /^ExecStartPost=.*artifacts:sync-remix -- --scheduled$/m,
    );
    assert.match(unit, /^Nice=\d+$/m);
    assert.match(unit, /^IOSchedulingClass=idle$/m);

    const script = await source("apps/web/scripts/sync-remix-artifacts.ts");
    assert.match(script, /includes\("--scheduled"\)/);
    assert.match(script, /syncRemixArtifactsFromWorker\(\{ force: !scheduled \}\)/);
    assert.match(script, /if \(!scheduled && summary\.errors\.length === 0/);
  });

  it("retains callback-only QA evidence in a response-after background task", async () => {
    const route = await source("apps/web/app/api/library/remix-sync/route.ts");
    const callback = await source("apps/web/lib/remixArtifactCallback.ts");
    assert.match(route, /scheduleRemixArtifactCallback\(body\.job\)/);
    assert.match(callback, /\bafter\(async \(\) =>/);
    assert.match(callback, /syncRemixArtifactsFromJobs\(\[job\]\)/);
  });

  it("keeps the scheduler's Twelve Labs post-step compatible with the CJS tsx transform", async () => {
    const script = await source("apps/web/scripts/process-twelvelabs-samples.ts");
    assert.doesNotMatch(script, /^await\s/m);
    assert.match(script, /async function main\(\)/);
    assert.match(script, /void main\(\)\.catch\(/);
  });
});

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

let store: typeof import("@/lib/renderArtifactStore");
const previousDbPath = process.env.RENDER_ARTIFACT_DB_PATH;

before(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pf-cover-jobs-"));
  process.env.RENDER_ARTIFACT_DB_PATH = path.join(dir, "artifacts.sqlite");
  store = await import("@/lib/renderArtifactStore");
});

after(() => {
  if (previousDbPath === undefined) delete process.env.RENDER_ARTIFACT_DB_PATH;
  else process.env.RENDER_ARTIFACT_DB_PATH = previousDbPath;
});

describe("Render cover jobs", () => {
  it("queues one cover per delivery however many videos it indexes", () => {
    // The 70 variants of a batch must not queue 70 extractions.
    for (let index = 0; index < 70; index += 1) {
      store.enqueueRenderCoverJob("remix:job_batch", `remix-version:v${index}`);
    }
    const pending = store.listPendingRenderCoverJobs(100)
      .filter((job) => job.deliveryId === "remix:job_batch");
    assert.equal(pending.length, 1);
    // The first artifact seen represents the delivery; later ones do not
    // overwrite it, so the cover stays stable across a batch filling in.
    assert.equal(pending[0].artifactId, "remix-version:v0");
  });

  it("separate deliveries each get their own job", () => {
    store.enqueueRenderCoverJob("remix:job_other", "remix-version:o1");
    const ids = store.listPendingRenderCoverJobs(100).map((job) => job.deliveryId);
    assert.ok(ids.includes("remix:job_batch"));
    assert.ok(ids.includes("remix:job_other"));
  });

  it("ignores an empty delivery or artifact id rather than storing junk", () => {
    const before = store.listPendingRenderCoverJobs(100).length;
    store.enqueueRenderCoverJob("", "remix-version:x");
    store.enqueueRenderCoverJob("remix:job_x", "  ");
    assert.equal(store.listPendingRenderCoverJobs(100).length, before);
  });

  it("retries a failure and only gives up once attempts run out", () => {
    store.enqueueRenderCoverJob("remix:job_flaky", "remix-version:f1");
    for (let attempt = 1; attempt < store.RENDER_COVER_JOB_MAX_ATTEMPTS; attempt += 1) {
      store.failRenderCoverJob("remix:job_flaky", `attempt ${attempt} failed`);
      const still = store.listPendingRenderCoverJobs(100)
        .find((job) => job.deliveryId === "remix:job_flaky");
      assert.ok(still, `job should still be pending after ${attempt} attempt(s)`);
      assert.equal(still.attempts, attempt);
    }
    store.failRenderCoverJob("remix:job_flaky", "final failure");
    const gone = store.listPendingRenderCoverJobs(100)
      .find((job) => job.deliveryId === "remix:job_flaky");
    assert.equal(gone, undefined);
    assert.equal(store.getRenderCoverJobStats().failed, 1);
  });

  it("a completed delivery stops being claimed", () => {
    store.completeRenderCoverJob("remix:job_other");
    const ids = store.listPendingRenderCoverJobs(100).map((job) => job.deliveryId);
    assert.ok(!ids.includes("remix:job_other"));
    assert.ok(store.getRenderCoverJobStats().done >= 1);
  });
});

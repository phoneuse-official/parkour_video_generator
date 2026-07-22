import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

let store: typeof import("@/lib/renderArtifactStore");
const previousDbPath = process.env.RENDER_ARTIFACT_DB_PATH;

const enqueue = (deliveryId: string, artifactId: string, sourceKey = "instagram:XYZ") =>
  store.enqueueRenderCoverJob({ deliveryId, artifactId, pipeline: "remix", sourceKey });

before(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pf-cover-jobs-"));
  process.env.RENDER_ARTIFACT_DB_PATH = path.join(dir, "artifacts.sqlite");
  store = await import("@/lib/renderArtifactStore");
});

after(() => {
  store.closeRenderArtifactStoreForTests();
  if (previousDbPath === undefined) delete process.env.RENDER_ARTIFACT_DB_PATH;
  else process.env.RENDER_ARTIFACT_DB_PATH = previousDbPath;
});

describe("Render delivery cover jobs", () => {
  it("queues one cover per delivery and rejects a mismatched source", () => {
    for (let index = 0; index < 70; index += 1) enqueue("remix:job_batch", `v${index}`);
    const jobs = store.listRenderCoverJobs().filter((job) => job.deliveryId === "remix:job_batch");
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].artifactId, "v69");
    assert.throws(() => enqueue("remix:job_batch", "wrong", "instagram:OTHER"), /source identity/);
  });

  it("claims atomically and a lost lease cannot complete another worker's job", () => {
    const first = store.claimRenderCoverJob("worker-a");
    assert.equal(first?.deliveryId, "remix:job_batch");
    assert.equal(store.claimRenderCoverJob("worker-b"), null);
    assert.throws(() => store.completeRenderCoverJob({
      deliveryId: first!.deliveryId, leaseToken: "worker-b", coverPath: "/tmp/no.jpg", artifactId: first!.artifactId,
    }), /lease was lost/);
    store.failRenderCoverJob(first!.deliveryId, "worker-a", "transient");
    assert.equal(store.listRenderCoverJobs()[0].status, "pending");
  });

  it("retries through the bounded attempt budget", () => {
    let current = store.listRenderCoverJobs()[0];
    while (current.status !== "failed") {
      const leaseToken = `worker-${current.attempts + 1}`;
      const job = store.claimRenderCoverJob(leaseToken);
      assert.ok(job);
      store.failRenderCoverJob(job.deliveryId, leaseToken, `failure ${job.attempts}`);
      current = store.listRenderCoverJobs()[0];
    }
    assert.equal(current.attempts, store.RENDER_COVER_JOB_MAX_ATTEMPTS);
    assert.equal(store.claimRenderCoverJob("worker-after"), null);
  });

  it("a different artifact can revive a failed delivery job", () => {
    enqueue("remix:job_batch", "replacement");
    const job = store.claimRenderCoverJob("worker-replacement");
    assert.equal(job?.artifactId, "replacement");
    store.completeRenderCoverJob({
      deliveryId: job!.deliveryId,
      leaseToken: "worker-replacement",
      coverPath: "/covers/remix_job_batch.jpg",
      artifactId: job!.artifactId,
    });
    assert.equal(store.getRenderDelivery("remix:job_batch")?.coverPath, "/covers/remix_job_batch.jpg");
    assert.equal(store.listRenderCoverJobs()[0].status, "done");
  });
});

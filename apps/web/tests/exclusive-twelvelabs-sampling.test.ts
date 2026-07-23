import assert from "node:assert/strict";
import { mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { enqueueExclusiveTwelveLabsSample } from "../lib/exclusiveTwelveLabsSampling";

const tempDirs: string[] = [];

afterEach(async () => {
  delete process.env.TWELVELABS_SAMPLE_QUEUE_DIR;
  delete process.env.TWELVELABS_SAMPLE_FAMILY_HEAD;
  delete process.env.TWELVELABS_SAMPLE_RATE;
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("non-blocking Twelve Labs sampling queue", () => {
  it("takes the configured family head and enqueues each render idempotently", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "pf-tl-samples-"));
    tempDirs.push(root);
    process.env.TWELVELABS_SAMPLE_QUEUE_DIR = root;
    process.env.TWELVELABS_SAMPLE_FAMILY_HEAD = "1";
    process.env.TWELVELABS_SAMPLE_RATE = "0";
    const base = {
      companyId: "dapital",
      scriptNumber: 1,
      familyKey: "G01",
      batchKey: "batch-1",
      videoPath: "/tmp/dapital-one.mp4",
      videoSha256: "a".repeat(64),
      compositionSidecarPath: "/tmp/dapital-one.mp4.composition.json",
    };

    const first = await enqueueExclusiveTwelveLabsSample({ ...base, variantId: "one" });
    const duplicate = await enqueueExclusiveTwelveLabsSample({ ...base, variantId: "one" });
    const firstJob = (await readdir(path.join(root, "pending")))[0];
    assert.ok(firstJob);
    await rename(
      path.join(root, "pending", firstJob),
      path.join(root, "completed", firstJob),
    );
    const duplicateAfterCompletion = await enqueueExclusiveTwelveLabsSample({
      ...base,
      variantId: "one",
    });
    const sameFamily = await enqueueExclusiveTwelveLabsSample({
      ...base,
      variantId: "two",
      videoPath: "/tmp/dapital-two.mp4",
      videoSha256: "b".repeat(64),
    });
    const nextFamily = await enqueueExclusiveTwelveLabsSample({
      ...base,
      variantId: "three",
      familyKey: "G02",
      videoPath: "/tmp/dapital-three.mp4",
      videoSha256: "c".repeat(64),
    });

    assert.deepEqual(first, { enqueued: true, reason: "family-head" });
    assert.equal(duplicate.enqueued, false);
    assert.equal(duplicateAfterCompletion.enqueued, false);
    assert.equal(sameFamily.enqueued, false);
    assert.deepEqual(nextFamily, { enqueued: true, reason: "family-head" });
    assert.equal((await readdir(path.join(root, "pending"))).length, 1);
    assert.equal((await readdir(path.join(root, "completed"))).length, 1);
    assert.equal((await readdir(path.join(root, "seen"))).length, 2);
  });
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { acquireExclusiveGenerationLock } from "../lib/exclusiveGenerationLock";

async function writeDeadOwnerLock(lockDir: string, ageMs = 120_000): Promise<void> {
  const deadPid = 2_000_000_000;
  const owner: Record<string, unknown> = {
    version: 1,
    token: randomUUID(),
    pid: deadPid,
    hostname: hostname(),
    createdAt: new Date(Date.now() - ageMs).toISOString(),
  };
  if (process.platform === "linux") {
    owner.bootId = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
    owner.processStartTicks = "1";
  }
  await mkdir(lockDir, { recursive: true });
  await writeFile(path.join(lockDir, "owner"), JSON.stringify(owner));
  await writeFile(path.join(lockDir, "heartbeat"), `${owner.token}\n`);
  const old = new Date(Date.now() - ageMs);
  await utimes(path.join(lockDir, "heartbeat"), old, old);
}

describe("variant generation lock", () => {
  it("blocks a duplicate paid request until the owner releases", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-lock-${process.pid}-${Date.now()}`);
    try {
      const first = await acquireExclusiveGenerationLock({ scopedVariantId: "dapital-xlsx-001", rootDir: root });
      const duplicate = await acquireExclusiveGenerationLock({ scopedVariantId: "dapital-xlsx-001", rootDir: root });
      assert.equal(first.acquired, true);
      assert.equal(duplicate.acquired, false);
      await first.release();
      const next = await acquireExclusiveGenerationLock({ scopedVariantId: "dapital-xlsx-001", rootDir: root });
      assert.equal(next.acquired, true);
      await next.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("atomically replaces a genuinely stale lock", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-stale-${process.pid}-${Date.now()}`);
    const lockDir = path.join(root, "cluely-xlsx-002.lock");
    try {
      await writeDeadOwnerLock(lockDir);
      const lock = await acquireExclusiveGenerationLock({
        scopedVariantId: "cluely-xlsx-002",
        rootDir: root,
        staleMs: 60_000,
      });
      assert.equal(lock.acquired, true);
      await lock.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("immediately replaces an exact dead owner even when its heartbeat is fresh", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-dead-fresh-${process.pid}-${Date.now()}`);
    const lockDir = path.join(root, "dapital-xlsx-dead-fresh.lock");
    try {
      await writeDeadOwnerLock(lockDir, 0);
      const lock = await acquireExclusiveGenerationLock({
        scopedVariantId: "dapital-xlsx-dead-fresh",
        rootDir: root,
      });
      assert.equal(lock.acquired, true);
      await lock.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("allows exactly one winner when stale-lock contenders race", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-race-${process.pid}-${Date.now()}`);
    const scopedVariantId = "dapital-xlsx-race";
    const lockDir = path.join(root, `${scopedVariantId}.lock`);
    try {
      await writeDeadOwnerLock(lockDir);

      const contenders = await Promise.all(
        Array.from({ length: 12 }, () => acquireExclusiveGenerationLock({
          scopedVariantId,
          rootDir: root,
          staleMs: 60_000,
        })),
      );
      const winners = contenders.filter((lock) => lock.acquired);
      assert.equal(winners.length, 1);

      const duplicate = await acquireExclusiveGenerationLock({ scopedVariantId, rootDir: root });
      assert.equal(duplicate.acquired, false);
      await Promise.all(contenders.map((lock) => lock.release()));

      const afterRelease = await acquireExclusiveGenerationLock({ scopedVariantId, rootDir: root });
      assert.equal(afterRelease.acquired, true);
      await afterRelease.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not steal a stale-timestamp lock while the exact owner is alive", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-owner-${process.pid}-${Date.now()}`);
    const scopedVariantId = "cluely-xlsx-owner";
    const lockDir = path.join(root, `${scopedVariantId}.lock`);
    try {
      const liveOwner = await acquireExclusiveGenerationLock({ scopedVariantId, rootDir: root });
      assert.equal(liveOwner.acquired, true);
      const old = new Date(Date.now() - 120_000);
      await utimes(path.join(lockDir, "heartbeat"), old, old);

      const replacement = await acquireExclusiveGenerationLock({
        scopedVariantId,
        rootDir: root,
        staleMs: 60_000,
      });
      assert.equal(replacement.acquired, false);
      await liveOwner.release();

      const next = await acquireExclusiveGenerationLock({ scopedVariantId, rootDir: root });
      assert.equal(next.acquired, true);
      await next.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refreshes the owner heartbeat during a long paid operation", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-heartbeat-${process.pid}-${Date.now()}`);
    const scopedVariantId = "dapital-xlsx-heartbeat";
    const heartbeatPath = path.join(root, `${scopedVariantId}.lock`, "heartbeat");
    try {
      const owner = await acquireExclusiveGenerationLock({
        scopedVariantId,
        rootDir: root,
        heartbeatMs: 25,
      });
      assert.equal(owner.acquired, true);
      const before = (await stat(heartbeatPath)).mtimeMs;
      await new Promise((resolve) => setTimeout(resolve, 90));
      const after = (await stat(heartbeatPath)).mtimeMs;
      assert.ok(after > before, `heartbeat did not advance (${before} -> ${after})`);
      await owner.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not let an old owner release a replacement owner's lock", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-replaced-${process.pid}-${Date.now()}`);
    const scopedVariantId = "cluely-xlsx-replaced";
    const lockDir = path.join(root, `${scopedVariantId}.lock`);
    const movedDir = `${lockDir}.old-owner`;
    try {
      const oldOwner = await acquireExclusiveGenerationLock({ scopedVariantId, rootDir: root });
      assert.equal(oldOwner.acquired, true);
      // Simulate the exact post-rename/pre-release race without teaching the
      // lock implementation to steal from a live process.
      await rename(lockDir, movedDir);
      const replacement = await acquireExclusiveGenerationLock({ scopedVariantId, rootDir: root });
      assert.equal(replacement.acquired, true);
      await oldOwner.release();

      const duplicate = await acquireExclusiveGenerationLock({ scopedVariantId, rootDir: root });
      assert.equal(duplicate.acquired, false, "stale release must not remove the replacement lock");
      await replacement.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails closed when a stale owner receipt is malformed", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-malformed-${process.pid}-${Date.now()}`);
    const scopedVariantId = "dapital-xlsx-malformed";
    const lockDir = path.join(root, `${scopedVariantId}.lock`);
    try {
      await mkdir(lockDir, { recursive: true });
      await writeFile(path.join(lockDir, "owner"), "not-json");
      await writeFile(path.join(lockDir, "heartbeat"), "unknown\n");
      const old = new Date(Date.now() - 120_000);
      await utimes(path.join(lockDir, "heartbeat"), old, old);

      await assert.rejects(
        acquireExclusiveGenerationLock({ scopedVariantId, rootDir: root, staleMs: 60_000 }),
        /owner receipt is not valid JSON/i,
      );
      assert.equal((await readFile(path.join(lockDir, "owner"), "utf8")), "not-json");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects path-like scoped variant ids", async () => {
    const root = path.join(tmpdir(), `exclusive-generation-path-${process.pid}-${Date.now()}`);
    try {
      await assert.rejects(
        acquireExclusiveGenerationLock({ scopedVariantId: "../../outside", rootDir: root }),
        /Invalid company-scoped variant id/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

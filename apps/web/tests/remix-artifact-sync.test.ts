import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { access, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-remix-authority-"));
process.env.GENERATED_DIR = root;
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "render-artifacts.sqlite");
process.env.REMIX_IMPORT_ALLOWED_ROOTS = root;
process.env.ARTIFACT_DOWNLOAD_SECRET = "remix-authority-test-secret-at-least-24-characters";
process.env.REMIX_ARTIFACT_AUTO_SYNC_ENABLED = "1";

let store: typeof import("../lib/renderArtifactStore");
let sync: typeof import("../lib/remixArtifactSync");
let library: typeof import("../lib/libraryRenders");

function fakeMp4(label: string): Buffer {
  const brand = Buffer.from("isom0000isomiso2", "ascii");
  const ftyp = Buffer.alloc(8 + brand.length);
  ftyp.writeUInt32BE(ftyp.length, 0);
  ftyp.write("ftyp", 4, "ascii");
  brand.copy(ftyp, 8);
  return Buffer.concat([ftyp, Buffer.from(label)]);
}

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

before(async () => {
  store = await import("../lib/renderArtifactStore");
  sync = await import("../lib/remixArtifactSync");
  library = await import("../lib/libraryRenders");
});

after(async () => {
  store.closeRenderArtifactStoreForTests();
  await rm(root, { recursive: true, force: true });
});

describe("Remix artifact authority sync", () => {
  it("snapshots semantic job versions, keeps no-op timestamps, and resets QA when bytes change", async () => {
    const masterPath = path.join(root, "master.mp4");
    const variantPath = path.join(root, "variant.mp4");
    const masterBytes = fakeMp4("master-video");
    const variantBytes = fakeMp4("variant-video");
    await Promise.all([
      writeFile(masterPath, masterBytes),
      writeFile(variantPath, variantBytes),
    ]);
    const jobs = [
      // Bootstrap is newest-first in production, so the child commonly arrives
      // before its parent. Sync must still persist complete lineage.
      {
        id: "job-variant",
        title: "Master source · variant 1",
        status: "COMPLETED",
        final_path: variantPath,
        parent_job_id: "job-master",
        variant_index: 1,
        created_at: "2026-07-01T02:00:00.000Z",
        updated_at: "2026-07-01T03:00:00.000Z",
        selectedCharacterIds: ["stewie_nano", "peter_interviewcoder"],
        hardAdId: "ad_interviewcoder",
      },
      {
        id: "job-master",
        title: "Master source",
        status: "COMPLETED",
        finalPath: masterPath,
        sourceVideoId: "source-one",
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T01:00:00.000Z",
        selectedCharacterIds: ["stewie_clean", "peter_interviewcoder"],
        hardAdId: "ad_interviewcoder",
        brollQa: {
          version: 1,
          reportPath: path.join(root, "job-master-v1-precise-report.json"),
          releaseReady: true,
          issues: [{
            startSec: 1.2,
            endSec: 2.4,
            type: "background_leak",
            severity: "high",
            evidence: "Panel background remains.",
            suggestedAction: "manual_review",
          }],
        },
      },
      { id: "job-running", status: "PROCESSING" },
      // Exclusive-queue jobs share the worker jobs table but register their
      // artifacts at render time; the remix sweep must skip them instead of
      // failing the allowed-roots preflight and freezing the batch.
      {
        id: "job-exclusive",
        status: "COMPLETED",
        pipeline: "exclusive",
        finalPath: "/definitely/outside/allowed/roots/cluely-xlsx-1000.mp4",
      },
    ];

    const first = await sync.syncRemixArtifactsFromJobs(jobs);
    assert.deepEqual(
      { scanned: first.scanned, eligible: first.eligible, indexed: first.indexed, unchanged: first.unchanged, skipped: first.skipped },
      { scanned: 4, eligible: 2, indexed: 2, unchanged: 0, skipped: 2 },
    );
    assert.deepEqual(first.errors, []);
    assert.equal(store.getRenderArtifact("remix:job-exclusive"), null);

    const master = store.getRenderArtifact("remix:job-master")!;
    const variant = store.getRenderArtifact("remix:job-variant")!;
    assert.match(master.id, /^remix-version:[a-f0-9]{64}$/);
    assert.equal(master.pipeline, "remix");
    assert.equal(master.role, "master");
    assert.equal(master.groupId, "remix:job-master");
    assert.equal(master.qaStatus, "unscored");
    assert.equal(master.readyToPost, false);
    assert.equal(master.metadata.workerJobId, "job-master");
    assert.equal(master.metadata.workerFinalPath, await realpath(masterPath));
    assert.equal(master.metadata.workerUpdatedAt, "2026-07-01T01:00:00.000Z");
    assert.deepEqual(master.metadata.workerSelectedCharacterIds, ["stewie_clean", "peter_interviewcoder"]);
    assert.equal(master.metadata.workerPeterAssetId, "peter_interviewcoder");
    assert.equal(master.metadata.workerHasHardAd, true);
    assert.equal(master.metadata.workerHardAdId, "ad_interviewcoder");
    assert.equal(master.gateIssues[0]?.type, "background_leak");
    assert.equal(
      (master.metadata.extractionGateIssues as Array<{ type?: string }>)[0]?.type,
      "background_leak",
    );
    assert.equal(path.dirname(master.filePath), path.join(root, "history", "remix-artifacts"));
    assert.deepEqual(await readFile(master.filePath), masterBytes);
    const authorityMtimeMs = (await stat(master.filePath)).mtimeMs;
    assert.equal(variant.role, "variant");
    assert.equal(variant.parentArtifactId, master.id);
    assert.equal(variant.groupId, "remix:job-master");
    assert.equal(variant.metadata.workerRootJobId, "job-master");
    assert.equal(variant.metadata.workerParentJobId, "job-master");
    assert.equal(variant.metadata.workerVariantIndex, 1);
    assert.equal(variant.metadata.workerPeterAssetId, "peter_interviewcoder");

    const sqliteModule = (process as unknown as {
      getBuiltinModule?: (id: string) => { DatabaseSync?: new (filename: string) => {
        exec: (sql: string) => void;
        close: () => void;
      } };
    }).getBuiltinModule?.("node:sqlite");
    assert.ok(sqliteModule?.DatabaseSync);
    const database = new sqliteModule.DatabaseSync(process.env.RENDER_ARTIFACT_DB_PATH!);
    database.exec("UPDATE render_artifacts SET updated_at='2026-01-01T00:00:00.000Z' WHERE pipeline='remix'");
    database.close();

    const second = await sync.syncRemixArtifactsFromJobs(jobs);
    assert.equal(second.indexed, 0);
    assert.equal(second.unchanged, 2);
    assert.deepEqual(second.errors, []);
    assert.equal(store.getRenderArtifact("remix:job-master")?.updatedAt, "2026-01-01T00:00:00.000Z");
    assert.equal(store.getRenderArtifact("remix:job-variant")?.updatedAt, "2026-01-01T00:00:00.000Z");
    assert.equal((await stat(master.filePath)).mtimeMs, authorityMtimeMs);

    const adFreeIdentity = await sync.syncRemixArtifactsFromJobs(jobs.map((job) =>
      job.id === "job-master"
        ? { ...job, selectedCharacterIds: ["stewie_clean", "peter_cluely"], hardAdId: null }
        : job));
    assert.equal(adFreeIdentity.unchanged, 2);
    const identityUpdated = store.getRenderArtifact("remix:job-master")!;
    assert.equal(identityUpdated.metadata.workerPeterAssetId, "peter_cluely");
    assert.equal(identityUpdated.metadata.workerHasHardAd, false);
    assert.equal(identityUpdated.metadata.workerHardAdId, undefined);

    store.upsertRenderArtifact({
      ...master,
      qaStatus: "pass",
      gateScore: 96,
      gateDecision: "pass",
      readyToPost: true,
    });
    const fixedBytes = fakeMp4("master-fixed-version");
    await writeFile(masterPath, fixedBytes);
    // A CoW/real-copy snapshot must not follow an in-place Worker rewrite.
    assert.deepEqual(await readFile(master.filePath), masterBytes);

    const changed = await sync.syncRemixArtifactsFromJobs(jobs);
    assert.equal(changed.indexed, 1);
    assert.deepEqual(changed.errors, []);
    const repaired = store.getRenderArtifact("remix:job-master")!;
    assert.notEqual(repaired.id, master.id);
    assert.equal(repaired.role, "repair");
    assert.equal(repaired.parentArtifactId, master.id);
    assert.equal(repaired.qaStatus, "unscored");
    assert.equal(repaired.gateScore, undefined);
    assert.equal(repaired.readyToPost, false);
    assert.equal(repaired.metadata.previousArtifactId, master.id);
    assert.deepEqual(await readFile(repaired.filePath), fixedBytes);
    assert.deepEqual(await readFile(master.filePath), masterBytes);
    assert.equal(store.getRenderArtifact(master.id)?.qaStatus, "superseded");

    await Promise.all([rm(masterPath), rm(variantPath)]);
    assert.deepEqual(await readFile(repaired.filePath), fixedBytes);
    assert.deepEqual(await readFile(variant.filePath), variantBytes);
    assert.equal(store.getRenderArtifact("remix:job-master")?.id, repaired.id);
    assert.equal(store.getRenderArtifact("remix:job-variant")?.id, variant.id);
  });

  it("deduplicates identical source bytes and repoints only the changed semantic alias", async () => {
    const sharedPath = path.join(root, "shared.mp4");
    await writeFile(sharedPath, fakeMp4("shared-output"));
    const sharedAJob = { id: "shared-a", title: "Shared A", status: "COMPLETED", finalPath: sharedPath };
    const sharedBJob = { id: "shared-b", title: "Shared B", status: "COMPLETED", finalPath: sharedPath };
    // Reverse bootstrap order to prove the canonical primary group is chosen
    // deterministically rather than by newest-first input order.
    const jobs = [sharedBJob, sharedAJob];
    const first = await sync.syncRemixArtifactsFromJobs(jobs);
    assert.equal(first.indexed, 1);
    assert.equal(first.unchanged, 1);
    assert.deepEqual(first.errors, []);
    const sharedA = store.getRenderArtifact("remix:shared-a")!;
    const sharedB = store.getRenderArtifact("remix:shared-b")!;
    assert.equal(sharedA.id, sharedB.id);
    assert.equal(sharedA.groupId, "remix:shared-a");
    assert.deepEqual(
      store.listRenderArtifactAliases(sharedA.id).map((alias) => alias.aliasId),
      ["remix:shared-a", "remix:shared-b"],
    );
    assert.deepEqual(
      store.listRenderArtifactAliases(sharedA.id).map((alias) => alias.groupId),
      ["remix:shared-a", "remix:shared-b"],
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ jobs })) as typeof fetch;
    try {
      assert.deepEqual(await library.listLibraryGroupRenderIds("remix", "remix:shared-a"), [sharedA.id]);
      assert.deepEqual(await library.listLibraryGroupRenderIds("remix", "remix:shared-b"), [sharedA.id]);
      const sharedBPage = await library.buildLibraryPage({
        pipeline: "remix",
        groupId: "remix:shared-b",
        limit: 10,
      });
      assert.equal(sharedBPage.renders.length, 1);
      assert.equal(sharedBPage.renders[0]?.groupId, "remix:shared-b");
      assert.equal(sharedBPage.renders[0]?.jobId, "shared-b");
    } finally {
      globalThis.fetch = originalFetch;
    }

    const changedPath = path.join(root, "shared-a-fixed.mp4");
    await writeFile(changedPath, fakeMp4("shared-a-fixed"));
    const changed = await sync.syncRemixArtifactsFromJobs([
      { ...sharedAJob, finalPath: changedPath },
      sharedBJob,
    ]);
    assert.equal(changed.indexed, 1);
    assert.deepEqual(changed.errors, []);
    const changedA = store.getRenderArtifact("remix:shared-a")!;
    const unchangedB = store.getRenderArtifact("remix:shared-b")!;
    assert.notEqual(changedA.id, unchangedB.id);
    assert.equal(changedA.qaStatus, "unscored");
    assert.notEqual(unchangedB.qaStatus, "superseded");
    assert.deepEqual(
      store.listRenderArtifactAliases(unchangedB.id).map((alias) => alias.aliasId),
      ["remix:shared-b"],
    );
  });

  it("imports a child after bootstrap truncates its registered master without weakening delivery isolation", async () => {
    const masterPath = path.join(root, "truncated-root-master.mp4");
    const childPath = path.join(root, "truncated-root-child.mp4");
    const foreignPath = path.join(root, "truncated-root-foreign.mp4");
    await Promise.all([
      writeFile(masterPath, fakeMp4("truncated-root-master")),
      writeFile(childPath, fakeMp4("truncated-root-child")),
      writeFile(foreignPath, fakeMp4("truncated-root-foreign")),
    ]);
    const master = {
      id: "job_truncated_root",
      title: "Truncated root",
      status: "COMPLETED",
      finalPath: masterPath,
      sourceVideoId: "truncated-source",
      sourceRef: "https://www.instagram.com/reel/TRUNCATED/",
      remixSourceKey: "instagram:TRUNCATED",
      deliveryRootId: "remix:job_truncated_root",
    };
    const first = await sync.syncRemixArtifactsFromJobs([master]);
    assert.deepEqual(first.errors, []);
    assert.equal(first.indexed, 1);

    // Production bootstrap is newest-first and capped, so the child can be
    // present without its older master. The registered master is sufficient
    // only when its stable delivery/source identities all match.
    const child = await sync.syncRemixArtifactsFromJobs([{
      id: "job_truncated_child",
      title: "Truncated root · variant 501",
      status: "COMPLETED",
      finalPath: childPath,
      parentJobId: "job_truncated_root",
      variantIndex: 501,
      sourceVideoId: "truncated-source",
      sourceRef: "https://www.instagram.com/reel/TRUNCATED/",
      remixSourceKey: "instagram:TRUNCATED",
      deliveryRootId: "remix:job_truncated_root",
    }]);
    assert.deepEqual(child.errors, []);
    assert.equal(child.indexed, 1);
    const childArtifact = store.getRenderArtifact("remix:job_truncated_child")!;
    assert.equal(childArtifact.groupId, "remix:job_truncated_root");
    assert.equal(childArtifact.deliveryRootId, "remix:job_truncated_root");
    assert.equal(childArtifact.parentArtifactId, store.getRenderArtifact("remix:job_truncated_root")?.id);

    const foreign = await sync.syncRemixArtifactsFromJobs([{
      id: "job_truncated_foreign",
      title: "Foreign reel · variant 1",
      status: "COMPLETED",
      finalPath: foreignPath,
      parentJobId: "job_truncated_root",
      variantIndex: 1,
      sourceVideoId: "foreign-source",
      sourceRef: "https://www.instagram.com/reel/FOREIGN/",
      remixSourceKey: "instagram:FOREIGN",
      deliveryRootId: "remix:job_truncated_root",
    }]);
    assert.match(foreign.errors[0] ?? "", /different or unverifiable source/);
    assert.equal(store.getRenderArtifact("remix:job_truncated_foreign"), null);

    const unknown = await sync.syncRemixArtifactsFromJobs([{
      id: "job_unknown_root_child",
      title: "Unknown root child",
      status: "COMPLETED",
      finalPath: foreignPath,
      parentJobId: "job_unknown_root",
      variantIndex: 1,
      sourceVideoId: "unknown-source",
      sourceRef: "https://www.instagram.com/reel/UNKNOWN/",
      remixSourceKey: "instagram:UNKNOWN",
      deliveryRootId: "remix:job_unknown_root",
    }]);
    assert.match(unknown.errors[0] ?? "", /does not identify an existing job or registered delivery/);
    assert.equal(store.getRenderArtifact("remix:job_unknown_root_child"), null);
  });

  it("rejects outside-root, invalid-MP4, and symlink authority targets without writing aliases", async () => {
    const invalidPath = path.join(root, "invalid.mp4");
    await writeFile(invalidPath, Buffer.from("not an mp4"));
    const invalid = await sync.syncRemixArtifactsFromJobs([
      { id: "invalid-magic", status: "COMPLETED", finalPath: invalidPath },
    ]);
    assert.match(invalid.errors[0] ?? "", /valid MP4 ftyp/);
    assert.equal(store.getRenderArtifactAlias("remix:invalid-magic"), null);

    const outsideRoot = await import("node:fs/promises").then(({ mkdtemp }) =>
      mkdtemp(path.join(os.tmpdir(), "parkourforge-outside-remix-")));
    const outsidePath = path.join(outsideRoot, "outside.mp4");
    try {
      await writeFile(outsidePath, fakeMp4("outside"));
      const outside = await sync.syncRemixArtifactsFromJobs([
        { id: "outside-root", status: "COMPLETED", finalPath: outsidePath },
      ]);
      assert.match(outside.errors[0] ?? "", /outside REMIX_IMPORT_ALLOWED_ROOTS/);
      assert.equal(store.getRenderArtifactAlias("remix:outside-root"), null);
    } finally {
      await rm(outsideRoot, { recursive: true, force: true });
    }

    const symlinkBytes = fakeMp4("symlink-target");
    const symlinkSource = path.join(root, "symlink-source.mp4");
    await writeFile(symlinkSource, symlinkBytes);
    const authorityDir = path.join(root, "history", "remix-artifacts");
    await mkdir(authorityDir, { recursive: true });
    const authorityTarget = path.join(authorityDir, `${sha256(symlinkBytes)}.mp4`);
    await symlink(symlinkSource, authorityTarget);
    const symlinked = await sync.syncRemixArtifactsFromJobs([
      { id: "symlink-authority", status: "COMPLETED", finalPath: symlinkSource },
    ]);
    assert.match(symlinked.errors[0] ?? "", /symlinked/);
    assert.equal(store.getRenderArtifactAlias("remix:symlink-authority"), null);
  });

  it("preflights the whole batch before one transaction so an invalid tail writes zero rows", async () => {
    const validPath = path.join(root, "atomic-valid.mp4");
    const invalidPath = path.join(root, "atomic-invalid.mp4");
    await writeFile(validPath, fakeMp4("atomic-valid"));
    await writeFile(invalidPath, Buffer.from("invalid tail"));
    const before = store.getRenderArtifactStats().byPipeline.remix;
    const result = await sync.syncRemixArtifactsFromJobs([
      { id: "atomic-a-valid", status: "COMPLETED", finalPath: validPath },
      { id: "atomic-z-invalid", status: "COMPLETED", finalPath: invalidPath },
    ]);
    assert.match(result.errors[0] ?? "", /atomic-z-invalid.*valid MP4 ftyp/);
    assert.equal(result.indexed, 0);
    assert.equal(store.getRenderArtifactStats().byPipeline.remix, before);
    assert.equal(store.getRenderArtifactAlias("remix:atomic-a-valid"), null);
    assert.equal(store.getRenderArtifactAlias("remix:atomic-z-invalid"), null);
    await assert.rejects(access(path.join(root, "history", "remix-artifacts-sync.enabled")));
  });

  it("reports worker bootstrap failure instead of claiming an empty successful migration", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("unavailable", { status: 503 })) as typeof fetch;
    try {
      const result = await sync.syncRemixArtifactsFromWorker();
      assert.equal(result.scanned, 0);
      assert.equal(result.indexed, 0);
      assert.match(result.errors[0] ?? "", /bootstrap returned HTTP 503/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not mutate authority lazily before the explicit rollout marker is enabled", async () => {
    const originalSetting = process.env.REMIX_ARTIFACT_AUTO_SYNC_ENABLED;
    const originalToken = process.env.WORKER_PROXY_TOKEN;
    const originalFetch = globalThis.fetch;
    let fetches = 0;
    delete process.env.REMIX_ARTIFACT_AUTO_SYNC_ENABLED;
    process.env.WORKER_PROXY_TOKEN = "remix-callback-test-token";
    globalThis.fetch = (async () => {
      fetches += 1;
      return Response.json({ jobs: [] });
    }) as typeof fetch;
    try {
      const result = await sync.syncRemixArtifactsFromWorker();
      const pushed = await sync.syncRemixArtifactFromWorkerJob("disabled-push");
      const route = await import("../app/api/library/remix-sync/route");
      const response = await route.POST(new NextRequest("http://localhost/api/library/remix-sync", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-ParkourForge-Worker-Proxy-Token": "remix-callback-test-token",
        },
        body: JSON.stringify({ job: { id: "disabled-push", status: "COMPLETED" } }),
      }));
      const routePayload = await response.json() as { accepted?: boolean };
      assert.equal(fetches, 0);
      assert.equal(result.scanned, 0);
      assert.equal(result.indexed, 0);
      assert.deepEqual(result.errors, []);
      assert.equal(pushed.scanned, 0);
      assert.equal(pushed.indexed, 0);
      assert.deepEqual(pushed.errors, []);
      assert.equal(response.status, 202);
      assert.equal(routePayload.accepted, false);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalSetting === undefined) delete process.env.REMIX_ARTIFACT_AUTO_SYNC_ENABLED;
      else process.env.REMIX_ARTIFACT_AUTO_SYNC_ENABLED = originalSetting;
      if (originalToken === undefined) delete process.env.WORKER_PROXY_TOKEN;
      else process.env.WORKER_PROXY_TOKEN = originalToken;
    }
  });

  it("keeps push-triggered variants in their root lineage group", async () => {
    const rootPath = path.join(root, "deep-root.mp4");
    const childPath = path.join(root, "deep-child.mp4");
    const grandchildPath = path.join(root, "deep-grandchild.mp4");
    await Promise.all([
      writeFile(rootPath, fakeMp4("deep-root")),
      writeFile(childPath, fakeMp4("deep-child")),
      writeFile(grandchildPath, fakeMp4("deep-grandchild")),
    ]);
    const jobs = [
      {
        id: "deep-grandchild",
        status: "COMPLETED",
        finalPath: grandchildPath,
        parentJobId: "deep-child",
        variantIndex: 2,
      },
      {
        id: "deep-child",
        status: "COMPLETED",
        finalPath: childPath,
        parentJobId: "deep-root",
        variantIndex: 1,
      },
      {
        id: "deep-root",
        status: "COMPLETED",
        finalPath: rootPath,
      },
    ];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ jobs })) as typeof fetch;
    try {
      const result = await sync.syncRemixArtifactFromWorkerJob("deep-grandchild");
      assert.deepEqual(result.errors, []);
      assert.equal(result.indexed, 3);
      const rootArtifact = store.getRenderArtifact("remix:deep-root")!;
      const childArtifact = store.getRenderArtifact("remix:deep-child")!;
      const grandchildArtifact = store.getRenderArtifact("remix:deep-grandchild")!;
      assert.equal(childArtifact.parentArtifactId, rootArtifact.id);
      assert.equal(grandchildArtifact.parentArtifactId, childArtifact.id);
      assert.equal(grandchildArtifact.groupId, "remix:deep-root");
      assert.equal(grandchildArtifact.metadata.workerRootJobId, "deep-root");
      assert.equal(
        store.getRenderArtifactAlias("remix:deep-grandchild")?.groupId,
        "remix:deep-root",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("promotes only a hash-bound provider publish pass with clean extraction QA", async () => {
    const source = path.join(root, "publish-gated-remix.mp4");
    const bytes = fakeMp4("publish-gated-remix");
    await writeFile(source, bytes);
    const baseJob = {
      id: "publish-gated-remix",
      status: "COMPLETED",
      finalPath: source,
      brollQa: {
        version: 1,
        releaseReady: true,
        issues: [],
        historicalIssues: [{
          startSec: 1,
          endSec: 2,
          type: "background_leak",
          severity: "high",
          evidence: "A repaired earlier pass.",
          suggestedAction: "manual_review",
        }],
      },
    };
    const initial = await sync.syncRemixArtifactsFromJobs([baseJob]);
    assert.deepEqual(initial.errors, []);
    assert.equal(store.getRenderArtifact("remix:publish-gated-remix")?.qaStatus, "unscored");

    const publishQa = {
      version: 1,
      status: "completed",
      providerReview: true,
      fallback: false,
      reportPath: path.join(root, "remix_publish_qa.json"),
      publishScore: 96,
      decision: "pass",
      summary: "Complete and publishable.",
      issues: [],
      checks: {
        hookClearIn2s: true,
        scriptMatchesVisuals: true,
        captionsReadable: true,
        ctaVisible: true,
        brandSafe: true,
        musicNotOverpowering: true,
        backgroundNotDistracting: true,
        looksPublishReady: true,
      },
      artifactBinding: {
        finalSha256: sha256(bytes),
        finalBytes: bytes.length,
        finalDurationSec: 12.0,
      },
      contractBinding: {
        jobId: "publish-gated-remix",
        selectedCharacterIds: [],
        hardAdId: null,
      },
    };
    const scored = await sync.syncRemixArtifactsFromJobs([{ ...baseJob, publishQa }]);
    assert.deepEqual(scored.errors, []);
    const ready = store.getRenderArtifact("remix:publish-gated-remix")!;
    assert.equal(ready.qaStatus, "pass");
    assert.equal(ready.gateScore, 96);
    assert.equal(ready.gateDecision, "pass");
    assert.equal(ready.readyToPost, true);
    assert.equal(ready.durationSec, 12.0);
    assert.equal(ready.metadata.remixPublishQaVersion, 1);
    assert.equal((ready.metadata.extractionHistoricalGateIssues as unknown[]).length, 1);

    const stalePath = path.join(root, "stale-publish-gate.mp4");
    const staleBytes = fakeMp4("stale-publish-gate");
    await writeFile(stalePath, staleBytes);
    const stale = await sync.syncRemixArtifactsFromJobs([{
      ...baseJob,
      id: "stale-publish-gate",
      finalPath: stalePath,
      publishQa,
    }]);
    assert.deepEqual(stale.errors, []);
    const rejected = store.getRenderArtifact("remix:stale-publish-gate")!;
    assert.equal(rejected.qaStatus, "unscored");
    assert.equal(rejected.readyToPost, false);
  });

  it("keeps Library GET sync read-only while the durable deployment gate is active", async () => {
    const lockDir = path.join(root, "deploy-lock");
    await mkdir(lockDir, { recursive: true });
    await writeFile(path.join(lockDir, "write-gate"), "active\n");
    const source = path.join(root, "gated-lazy-source.mp4");
    await writeFile(source, fakeMp4("must-not-copy"));
    const originalLocal = process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
    const originalLock = process.env.PARKOURFORGE_DEPLOY_LOCK_DIR;
    const originalFetch = globalThis.fetch;
    let fetches = 0;
    process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = "1";
    process.env.PARKOURFORGE_DEPLOY_LOCK_DIR = lockDir;
    globalThis.fetch = (async () => {
      fetches += 1;
      return Response.json({ jobs: [] });
    }) as typeof fetch;
    const before = store.getRenderArtifactStats().total;
    const authorityDir = path.join(root, "history", "remix-artifacts");
    const filesBefore = await readdir(authorityDir).catch(() => []);
    try {
      const direct = await sync.syncRemixArtifactsFromJobs([
        { id: "gated-lazy", status: "COMPLETED", finalPath: source },
      ]);
      assert.equal(direct.indexed, 0);
      assert.equal(direct.skipped, 1);
      assert.match(direct.errors[0] ?? "", /deployment write gate active/);

      const lazy = await sync.syncRemixArtifactsFromWorker();
      assert.equal(fetches, 0);
      assert.match(lazy.errors[0] ?? "", /deployment write gate active/);
      await assert.rejects(sync.enableRemixArtifactAutoSync(), /deployment write gate/i);

      await library.buildLibraryPage({ pipeline: "remix", limit: 100 });
      assert.equal(fetches, 0);
      assert.equal(store.getRenderArtifactStats().total, before);
      assert.equal(store.getRenderArtifactAlias("remix:gated-lazy"), null);
      assert.deepEqual(await readdir(authorityDir).catch(() => []), filesBefore);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalLocal === undefined) delete process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
      else process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = originalLocal;
      if (originalLock === undefined) delete process.env.PARKOURFORGE_DEPLOY_LOCK_DIR;
      else process.env.PARKOURFORGE_DEPLOY_LOCK_DIR = originalLock;
      await rm(lockDir, { recursive: true, force: true });
    }
  });
});

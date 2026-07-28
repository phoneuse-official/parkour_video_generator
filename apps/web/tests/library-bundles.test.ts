import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-library-bundles-"));
const workerToken = "library-bundle-worker-token-at-least-24-characters";
process.env.GENERATED_DIR = root;
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "history", "render-artifacts.sqlite");
process.env.ARTIFACT_DOWNLOAD_SECRET = "library-bundle-test-secret-at-least-24-characters";
process.env.WORKER_PROXY_TOKEN = workerToken;
process.env.REMIX_IMPORT_ALLOWED_ROOTS = root;
process.env.REMIX_ARTIFACT_AUTO_SYNC_ENABLED = "1";

function fakeMp4(label: string): Buffer {
  const brand = Buffer.from("isom0000isomiso2", "ascii");
  const ftyp = Buffer.alloc(8 + brand.length);
  ftyp.writeUInt32BE(ftyp.length, 0);
  ftyp.write("ftyp", 4, "ascii");
  brand.copy(ftyp, 8);
  return Buffer.concat([ftyp, Buffer.from(label)]);
}

let store: typeof import("../lib/renderArtifactStore");
let bundles: typeof import("../lib/libraryBundles");
let library: typeof import("../lib/libraryRenders");
let remixSync: typeof import("../lib/remixArtifactSync");

async function addArtifact(id: string, groupId: string, title: string): Promise<void> {
  const filePath = path.join(root, "renders", `${id.replace(/[^a-z0-9]/gi, "-")}.mp4`);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, Buffer.from(`video:${id}`));
  store.upsertRenderArtifact({
    id,
    variantId: id.replace(/^production:/, ""),
    companyId: "dapital",
    pipeline: "production",
    role: "render",
    groupId,
    title,
    filePath,
    qaStatus: "pass",
    gateScore: 92,
    gateDecision: "pass",
    readyToPost: true,
    repairRound: 0,
  });
}

before(async () => {
  store = await import("../lib/renderArtifactStore");
  bundles = await import("../lib/libraryBundles");
  library = await import("../lib/libraryRenders");
  remixSync = await import("../lib/remixArtifactSync");
  await addArtifact("production:same-a", "group:same-title", "Same title");
  await addArtifact("production:same-b", "group:same-title", "Same title");
  for (let index = 0; index < 291; index += 1) {
    await addArtifact(`production:large-${index}`, "group:large", `Large ${index}`);
  }
});

after(async () => {
  store.closeRenderArtifactStoreForTests();
  await rm(root, { recursive: true, force: true });
});

describe("Library bundle manifests", () => {
  it("uses stable unique tar paths even when video titles collide", async () => {
    const ids = ["production:same-a", "production:same-b"];
    const first = await bundles.createLibraryBundle(ids, "same-title");
    const second = await bundles.createLibraryBundle(ids, "same-title");
    const firstNames = first.files.map((file) => file.archiveName);
    const secondNames = second.files.map((file) => file.archiveName);

    assert.equal(new Set(firstNames).size, 2);
    assert.deepEqual(firstNames, secondNames);
    assert.deepEqual(first.files.map((file) => file.artifactId), ids);
    assert.ok(firstNames.every((name) => Buffer.byteLength(name) <= 100));
    assert.ok(firstNames.every((name) => /--[a-f0-9]{16}\.mp4$/.test(name)));
  });

  it("rejects over 500 videos instead of truncating the request", async () => {
    await assert.rejects(
      bundles.createLibraryBundle(Array.from({ length: 501 }, (_, index) => `production:${index}`)),
      /at most 500 videos; received 501/,
    );
  });

  it("rejects a partial bundle instead of silently omitting a missing file", async () => {
    await addArtifact("production:partial-good", "group:partial", "Partial good");
    await addArtifact("production:partial-missing", "group:partial", "Partial missing");
    await rm(store.getRenderArtifact("production:partial-missing")!.filePath);
    await assert.rejects(
      bundles.createLibraryBundle(
        ["production:partial-good", "production:partial-missing"],
        "must-be-complete",
      ),
      /Bundle is incomplete.*production:partial-missing/,
    );
  });

  it("packages a whole-group download around a member whose file was reclaimed, but keeps hand-picked ids strict", async () => {
    await addArtifact("production:grp-a", "group:reclaimed", "Group A");
    await addArtifact("production:grp-b", "group:reclaimed", "Group B");
    await addArtifact("production:grp-gone", "group:reclaimed", "Group gone");
    // Simulate the disk autocleaner reclaiming a completed render while its
    // artifact row lingers — the exact state that made the 291-video Dapital
    // batch download fail with an all-or-nothing "打包失败".
    await rm(store.getRenderArtifact("production:grp-gone")!.filePath);

    const route = await import("../app/api/library/bundles/route");
    const groupResponse = await route.POST(new NextRequest("http://localhost/api/library/bundles", {
      method: "POST",
      headers: { "content-type": "application/json", "x-parkourforge-worker-proxy-token": workerToken },
      body: JSON.stringify({ pipeline: "production", groupId: "group:reclaimed", label: "reclaimed-group" }),
    }));
    const groupBody = await groupResponse.json() as { bundle?: { count?: number }; error?: string };
    assert.equal(groupResponse.status, 200, groupBody.error);
    assert.equal(groupBody.bundle?.count, 2);

    // Hand-picked ids must still fail loudly so the operator learns a chosen
    // video is gone (unchanged strict contract).
    await assert.rejects(
      bundles.createLibraryBundle(
        ["production:grp-a", "production:grp-b", "production:grp-gone"],
        "explicit-must-be-complete",
      ),
      /Bundle is incomplete.*production:grp-gone/,
    );
  });

  it("removes expired and invalid manifests without touching active manifests", async () => {
    const bundleDir = path.join(root, "history", "library-bundles");
    await mkdir(bundleDir, { recursive: true });
    const expiredId = "00000000-0000-4000-8000-000000000001";
    const invalidId = "00000000-0000-4000-8000-000000000002";
    const activeId = "00000000-0000-4000-8000-000000000003";
    await writeFile(path.join(bundleDir, `${expiredId}.json`), JSON.stringify({
      expiresAt: "2026-01-01T00:00:00.000Z",
    }));
    await writeFile(path.join(bundleDir, `${invalidId}.json`), "not-json");
    await writeFile(path.join(bundleDir, `${activeId}.json`), JSON.stringify({
      expiresAt: "2030-01-01T00:00:00.000Z",
    }));

    assert.equal(await bundles.cleanupExpiredLibraryBundles(Date.parse("2026-07-10T00:00:00.000Z")), 2);
    await assert.rejects(access(path.join(bundleDir, `${expiredId}.json`)));
    await assert.rejects(access(path.join(bundleDir, `${invalidId}.json`)));
    await access(path.join(bundleDir, `${activeId}.json`));
  });

  it("resolves and packages the complete server-side group beyond the 36-row UI page", async () => {
    const ids = await library.listLibraryGroupRenderIds("production", "group:large");
    assert.equal(ids.length, 291);

    const route = await import("../app/api/library/bundles/route");
    const response = await route.POST(new NextRequest("http://localhost/api/library/bundles", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-parkourforge-worker-proxy-token": workerToken,
      },
      body: JSON.stringify({ pipeline: "production", groupId: "group:large", label: "large-group" }),
    }));
    const body = await response.json() as { bundle?: { count?: number }; error?: string };
    assert.equal(response.status, 200, body.error);
    assert.equal(body.bundle?.count, 291);

    const page = await library.buildLibraryPage({
      pipeline: "production",
      groupId: "group:large",
      limit: 36,
    });
    assert.equal(page.renders.length, 36);
    assert.ok(page.renders.every((render) =>
      render.groupDownload.total === 291 && render.groupDownload.downloaded === 0));
  });

  it("groups Exclusive renders by batch instead of one client-wide bucket", async () => {
    const batches = ["dapital:wave-one:1-2", "dapital:wave-two:3-4"];
    for (const [index, batchId] of batches.entries()) {
      const filePath = path.join(root, "renders", `exclusive-batch-${index}.mp4`);
      await writeFile(filePath, `exclusive ${index}`);
      store.upsertRenderArtifact({
        id: `exclusive:dapital:batch-${index}`,
        variantId: `xlsx-00${index + 1}-batch-proof`,
        companyId: "dapital",
        pipeline: "exclusive",
        role: "render",
        batchId,
        groupId: "exclusive:dapital",
        title: `Exclusive batch ${index}`,
        filePath,
        qaStatus: "unscored",
        readyToPost: false,
        repairRound: 0,
      });
    }

    const page = await library.buildLibraryPage({ pipeline: "exclusive", limit: 100 });
    const batchRows = page.renders.filter((render) => render.id.startsWith("exclusive:dapital:batch-"));
    // Same-day exclusive batches fold into one day card per client (operator
    // request 2026-07-28): both slices share the exday group, and resolving
    // that group returns every batched row from the day.
    const dayGroups = new Set(batchRows.map((render) => render.groupId));
    assert.equal(dayGroups.size, 1);
    const dayGroup = [...dayGroups][0]!;
    assert.match(dayGroup, /^exday:dapital:\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(
      (await library.listLibraryGroupRenderIds("exclusive", dayGroup)).sort(),
      ["exclusive:dapital:batch-0", "exclusive:dapital:batch-1"],
    );
    // Per-batch resolution still works for delivery bundles keyed by batchId.
    assert.deepEqual(await library.listLibraryGroupRenderIds("exclusive", batches[0]!), [
      "exclusive:dapital:batch-0",
    ]);

    const historicalPath = path.join(root, "renders", "exclusive-historical.mp4");
    await writeFile(historicalPath, "historical exclusive");
    store.upsertRenderArtifact({
      id: "exclusive:dapital:historical-only",
      variantId: "historical-only",
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: "Historical only",
      filePath: historicalPath,
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
    });
    assert.deepEqual(
      await library.listLibraryGroupRenderIds("exclusive", "exclusive:dapital"),
      ["exclusive:dapital:historical-only"],
    );
  });

  it("serves background-imported Remix after worker-history removal without request-time synchronization", async () => {
    const remixPath = path.join(root, "remix.mp4");
    const remixBytes = fakeMp4("remix");
    await writeFile(remixPath, remixBytes);
    const originalFetch = globalThis.fetch;
    let bootstrapFetches = 0;
    let workerJobs: Array<Record<string, unknown>> = [{
      id: "remix-one",
      title: "Remix one",
      status: "COMPLETED",
      finalPath: remixPath,
      updatedAt: "2030-01-01T00:00:00.000Z",
    }];
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (String(input).endsWith("/api/bootstrap")) {
        bootstrapFetches += 1;
        return Response.json({ jobs: workerJobs });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    }) as typeof fetch;
    try {
      const readyBeforeRemixImport = store.getRenderArtifactStats().readyToPost;
      const unscoredBeforeRemixImport = store.getRenderArtifactStats().byQaStatus.unscored ?? 0;
      const imported = await remixSync.syncRemixArtifactsFromWorker({ force: true });
      assert.deepEqual(imported.errors, []);
      assert.equal(imported.indexed, 1);
      assert.equal(bootstrapFetches, 1);

      const page = await library.buildLibraryPage({ limit: 100 });
      const remix = page.renders.find((render) => render.jobId === "remix-one");
      assert.ok(remix);
      assert.equal(remix?.gate, "unscored");
      assert.equal(remix?.readyToPost, false);
      // Library reads consume only the durable authority populated by the
      // background importer. Their file probe must not revoke unrelated ready
      // inventory merely because another row is absent on this request.
      assert.equal(page.summary.readyToPost, readyBeforeRemixImport);
      assert.equal(page.summary.readyToPost, store.getRenderArtifactStats().readyToPost);
      assert.equal(page.summary.unscored, unscoredBeforeRemixImport + 1);
      assert.equal(page.summary.byPipeline.remix, 1);
      const authority = store.getRenderArtifact("remix:remix-one");
      assert.equal(authority?.pipeline, "remix");
      assert.equal(authority?.qaStatus, "unscored");
      assert.equal(authority?.readyToPost, false);
      assert.equal(authority?.metadata.workerJobId, "remix-one");
      assert.notEqual(authority?.filePath, remixPath);
      assert.deepEqual(await readFile(authority!.filePath), remixBytes);
      const authorityUpdatedAt = authority?.updatedAt;
      const authorityId = authority!.id;

      // Deleting the worker bootstrap row and its source MP4 must not remove or
      // degrade the content-addressed authority snapshot, and no Library action
      // is allowed to fetch Worker history as a fallback.
      workerJobs = [];
      await rm(remixPath);
      const afterHistoryRemoval = await library.buildLibraryPage({ pipeline: "remix", limit: 100 });
      assert.deepEqual(afterHistoryRemoval.renders.map((render) => render.id), [authorityId]);
      assert.equal(store.getRenderArtifact("remix:remix-one")?.updatedAt, authorityUpdatedAt);
      assert.deepEqual(
        await library.listLibraryGroupRenderIds("remix", "remix:remix-one"),
        [authorityId],
      );

      const bundle = await bundles.createLibraryBundle(["remix:remix-one"], "remix-authority");
      assert.equal(bundle.files.length, 1);
      assert.equal(bundle.files[0]?.path, authority?.filePath);
      assert.equal(bundle.files[0]?.qaStatus, "unscored");

      const signedUrl = new URL(remix!.href, "http://localhost");
      const remixRoute = await import("../app/api/library/file/remix/[jobId]/route");
      const rangeResponse = await remixRoute.GET(new NextRequest(signedUrl, {
        headers: { Range: "bytes=4-7" },
      }), { params: Promise.resolve({ jobId: "remix-one" }) });
      assert.equal(rangeResponse.status, 206);
      assert.equal(rangeResponse.headers.get("content-range"), `bytes 4-7/${remixBytes.length}`);
      assert.equal(Buffer.from(await rangeResponse.arrayBuffer()).toString(), "ftyp");
      assert.equal(store.getRenderArtifactDownloadSummaries([authorityId]).size, 0);

      const downloadUrl = new URL(remix!.href, "http://localhost");
      downloadUrl.searchParams.set("download", "1");
      const downloadResponse = await remixRoute.GET(new NextRequest(downloadUrl, {
        headers: { Range: "bytes=4-7" },
      }), { params: Promise.resolve({ jobId: "remix-one" }) });
      assert.equal(downloadResponse.status, 200);
      assert.equal(store.getRenderArtifactDownloadSummaries([authorityId]).size, 0);
      await downloadResponse.arrayBuffer();
      assert.equal(
        store.getRenderArtifactDownloadSummaries([authorityId]).get(authorityId)?.downloadCount,
        1,
      );

      const passPage = await library.buildLibraryPage({ pipeline: "all", gate: "pass", limit: 100 });
      assert.ok(passPage.renders.length > 0);
      assert.ok(passPage.renders.every((render) => render.gate === "pass"));
      assert.equal(passPage.renders.some((render) => render.pipeline === "remix"), false);
      assert.equal(bootstrapFetches, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("filters superseded rows in SQL so more than 500 cannot hide an active artifact", async () => {
    const groupId = "group:superseded-window";
    for (let index = 0; index < 501; index += 1) {
      store.upsertRenderArtifact({
        id: `production:superseded-window-${index}`,
        variantId: `superseded-window-${index}`,
        pipeline: "production",
        role: "render",
        groupId,
        title: `Superseded ${index}`,
        filePath: path.join(root, "renders", `superseded-window-${index}.mp4`),
        qaStatus: "superseded",
        readyToPost: false,
        repairRound: 0,
      });
    }
    store.upsertRenderArtifact({
      id: "production:after-superseded-window",
      variantId: "after-superseded-window",
      pipeline: "production",
      role: "render",
      groupId,
      title: "Active after superseded window",
      filePath: path.join(root, "renders", "after-superseded-window.mp4"),
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
    });
    await writeFile(
      store.getRenderArtifact("production:after-superseded-window")!.filePath,
      "active video",
    );
    const sqliteModule = (process as unknown as {
      getBuiltinModule?: (id: string) => { DatabaseSync?: new (filename: string) => {
        exec: (sql: string) => void;
        close: () => void;
      } };
    }).getBuiltinModule?.("node:sqlite");
    assert.ok(sqliteModule?.DatabaseSync);
    const database = new sqliteModule.DatabaseSync(process.env.RENDER_ARTIFACT_DB_PATH!);
    database.exec(`
      UPDATE render_artifacts
      SET updated_at='2000-01-01T00:00:00.000Z'
      WHERE id='production:after-superseded-window'
    `);
    database.close();

    const page = await library.buildLibraryPage({ pipeline: "production", groupId, limit: 36 });
    assert.deepEqual(page.renders.map((render) => render.id), ["production:after-superseded-window"]);
    assert.equal(page.nextCursor, null);
  });

  it("keeps Library GET availability checks read-only and honors includeSuperseded", async () => {
    const groupId = "group:read-only-availability";
    store.upsertRenderArtifact({
      id: "production:read-only-missing",
      variantId: "read-only-missing",
      pipeline: "production",
      role: "render",
      groupId,
      title: "Read-only missing",
      filePath: path.join(root, "renders", "read-only-missing.mp4"),
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
    });
    const before = store.getRenderArtifact("production:read-only-missing")!;
    const page = await library.buildLibraryPage({ pipeline: "production", groupId, limit: 36 });
    const after = store.getRenderArtifact("production:read-only-missing")!;
    assert.deepEqual(page.renders, []);
    assert.equal(after.availability, "available");
    assert.equal(after.missingObservations, 0);
    assert.equal(after.updatedAt, before.updatedAt);

    const supersededPath = path.join(root, "renders", "read-only-superseded.mp4");
    await writeFile(supersededPath, "superseded bytes");
    store.upsertRenderArtifact({
      id: "production:read-only-superseded",
      variantId: "read-only-superseded",
      pipeline: "production",
      role: "render",
      groupId,
      title: "Read-only superseded",
      filePath: supersededPath,
      qaStatus: "superseded",
      readyToPost: false,
      repairRound: 0,
    });
    const includingSuperseded = await library.buildLibraryPage({
      pipeline: "production",
      groupId,
      includeSuperseded: true,
      limit: 36,
    });
    assert.deepEqual(includingSuperseded.renders.map((render) => render.id), [
      "production:read-only-superseded",
    ]);
  });
  it("serves byte ranges of the bundle tar so interrupted downloads can resume", async () => {
    const manifest = await bundles.createLibraryBundle(
      ["production:same-a", "production:same-b"],
      "range-bundle",
    );
    const pathname = `/api/library/file/bundle/${manifest.id}`;
    const signed = await import("../lib/signedDownload");
    const query = await signed.signedDownloadQuery(pathname);
    const route = await import("../app/api/library/file/bundle/[bundleId]/route");
    const url = `http://localhost${pathname}?expires=${query.expires}&sig=${encodeURIComponent(query.sig)}`;

    const full = await route.GET(new NextRequest(url), { params: Promise.resolve({ bundleId: manifest.id }) });
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    const fullBytes = Buffer.from(await full.arrayBuffer());

    const ranged = await route.GET(new NextRequest(url, { headers: { Range: "bytes=100-999" } }), {
      params: Promise.resolve({ bundleId: manifest.id }),
    });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get("content-range"), `bytes 100-999/${fullBytes.length}`);
    const slice = Buffer.from(await ranged.arrayBuffer());
    assert.equal(slice.length, 900);
    assert.deepEqual(slice, fullBytes.subarray(100, 1000));

    const tail = await route.GET(new NextRequest(url, { headers: { Range: `bytes=${fullBytes.length - 64}-` } }), {
      params: Promise.resolve({ bundleId: manifest.id }),
    });
    assert.equal(tail.status, 206);
    assert.deepEqual(Buffer.from(await tail.arrayBuffer()), fullBytes.subarray(fullBytes.length - 64));

    const invalid = await route.GET(new NextRequest(url, { headers: { Range: `bytes=${fullBytes.length}-` } }), {
      params: Promise.resolve({ bundleId: manifest.id }),
    });
    assert.equal(invalid.status, 416);
  });

});

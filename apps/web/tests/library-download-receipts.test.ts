import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { NextRequest } from "next/server";

const originalEnvironment = {
  ARTIFACT_DOWNLOAD_SECRET: process.env.ARTIFACT_DOWNLOAD_SECRET,
  GENERATED_DIR: process.env.GENERATED_DIR,
  NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE: process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE,
  PRODUCTION_WORKER_BASE_URL: process.env.PRODUCTION_WORKER_BASE_URL,
  RENDER_ARTIFACT_DB_PATH: process.env.RENDER_ARTIFACT_DB_PATH,
};

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-download-receipts-"));
process.env.ARTIFACT_DOWNLOAD_SECRET = "download-receipt-secret-long-enough-for-tests";
process.env.GENERATED_DIR = path.join(root, "generated");
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "generated", "history", "render-artifacts.sqlite");
process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE = "";
process.env.PRODUCTION_WORKER_BASE_URL = "";

let store: typeof import("../lib/renderArtifactStore");
let bundles: typeof import("../lib/libraryBundles");
let library: typeof import("../lib/libraryRenders");
let signed: typeof import("../lib/signedDownload");
let fileResponse: typeof import("../lib/fileResponse");

async function addArtifact(id: string, contents: string): Promise<string> {
  const filePath = path.join(root, "renders", `${id.replace(/[^a-z0-9]/gi, "-")}.mp4`);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, Buffer.from(contents));
  store.upsertRenderArtifact({
    id,
    variantId: id.replace(/^production:/, ""),
    companyId: "dapital",
    pipeline: "production",
    role: "render",
    groupId: "receipt-group",
    title: id,
    filePath,
    qaStatus: "unscored",
    readyToPost: false,
    repairRound: 0,
  });
  return filePath;
}

before(async () => {
  store = await import("../lib/renderArtifactStore");
  bundles = await import("../lib/libraryBundles");
  library = await import("../lib/libraryRenders");
  signed = await import("../lib/signedDownload");
  fileResponse = await import("../lib/fileResponse");
  await addArtifact("production:receipt-one", "first-video-bytes");
  await addArtifact("production:receipt-two", "second-video-bytes");
});

after(async () => {
  store.closeRenderArtifactStoreForTests();
  await rm(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("Library download receipts", () => {
  it("does not complete a receipt for canceled or short streams", async () => {
    let completed = 0;
    const shortSource = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from("abc"));
        controller.close();
      },
    });
    const shortResponse = new Response(fileResponse.withStreamCompletion(
      shortSource,
      4,
      () => { completed += 1; },
    ));
    await assert.rejects(() => shortResponse.arrayBuffer(), /declared length/);
    assert.equal(completed, 0);

    const canceledSource = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from("abcd"));
        controller.close();
      },
    });
    const canceled = fileResponse.withStreamCompletion(
      canceledSource,
      4,
      () => { completed += 1; },
    );
    await canceled.cancel("test cancellation");
    assert.equal(completed, 0);
  });

  it("keeps preview Range requests unrecorded and records only a full attachment EOF", async () => {
    const artifactId = "production:receipt-one";
    const pathname = `/api/library/file/artifact/${encodeURIComponent(artifactId)}`;
    const href = await signed.signedDownloadUrl(pathname);
    const route = await import("../app/api/library/file/artifact/[artifactId]/route");

    const preview = await route.GET(new NextRequest(new URL(href, "http://localhost"), {
      headers: { Range: "bytes=0-3" },
    }), { params: Promise.resolve({ artifactId }) });
    assert.equal(preview.status, 206);
    await preview.arrayBuffer();
    assert.equal(store.getRenderArtifactDownloadSummaries([artifactId]).size, 0);

    const downloadUrl = new URL(href, "http://localhost");
    downloadUrl.searchParams.set("download", "1");
    const download = await route.GET(new NextRequest(downloadUrl, {
      headers: { Range: "bytes=4-7" },
    }), { params: Promise.resolve({ artifactId }) });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("accept-ranges"), "none");
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.equal(store.getRenderArtifactDownloadSummaries([artifactId]).size, 0);
    await download.arrayBuffer();
    assert.equal(store.getRenderArtifactDownloadSummaries([artifactId]).get(artifactId)?.downloadCount, 1);

    const canceled = await route.GET(new NextRequest(downloadUrl), {
      params: Promise.resolve({ artifactId }),
    });
    await canceled.body?.cancel("operator canceled");
    assert.equal(store.getRenderArtifactDownloadSummaries([artifactId]).get(artifactId)?.downloadCount, 1);
  });

  it("records a completed bundle atomically and exposes artifact/group state in Library", async () => {
    const artifactIds = ["production:receipt-one", "production:receipt-two"];
    const manifest = await bundles.createLibraryBundle(artifactIds, "receipt-bundle");
    assert.deepEqual(manifest.files.map((file) => file.artifactId), artifactIds);
    const pathname = `/api/library/file/bundle/${manifest.id}`;
    const href = await signed.signedDownloadUrl(pathname);
    const route = await import("../app/api/library/file/bundle/[bundleId]/route");

    const canceled = await route.GET(new NextRequest(new URL(href, "http://localhost")), {
      params: Promise.resolve({ bundleId: manifest.id }),
    });
    await canceled.body?.cancel("operator canceled");
    assert.equal(store.getRenderArtifactDownloadSummaries([artifactIds[1]!]).size, 0);

    const response = await route.GET(new NextRequest(new URL(href, "http://localhost")), {
      params: Promise.resolve({ bundleId: manifest.id }),
    });
    assert.equal(response.status, 200);
    assert.equal(store.getRenderArtifactDownloadSummaries(artifactIds).get(artifactIds[1]!)?.downloadCount, undefined);
    const bytes = await response.arrayBuffer();
    assert.equal(bytes.byteLength, Number(response.headers.get("content-length")));

    const summaries = store.getRenderArtifactDownloadSummaries(artifactIds);
    assert.equal(summaries.get(artifactIds[0]!)?.downloadCount, 2);
    assert.equal(summaries.get(artifactIds[1]!)?.downloadCount, 1);
    assert.equal(summaries.get(artifactIds[0]!)?.downloadedAt, summaries.get(artifactIds[1]!)?.downloadedAt);

    const page = await library.buildLibraryPage({ pipeline: "production", limit: 36 });
    const first = page.renders.find((render) => render.id === artifactIds[0]);
    const second = page.renders.find((render) => render.id === artifactIds[1]);
    assert.ok(first);
    assert.ok(second);
    assert.ok(first.downloadHref.endsWith("&download=1"));
    assert.equal(first.downloadCount, 2);
    assert.equal(second.downloadCount, 1);
    assert.deepEqual(first.groupDownload, {
      total: 2,
      downloaded: 2,
      lastDownloadedAt: first.groupDownload.lastDownloadedAt,
    });
    assert.ok(first.groupDownload.lastDownloadedAt);
  });

  it("re-downloading a partial group bundles only the undownloaded remainder", async () => {
    // receipt-one/-two carry receipts from the bundle test above; -three is new.
    await addArtifact("production:receipt-three", "third-video-bytes");
    const remaining = store.filterUndownloadedArtifactIds([
      "production:receipt-one",
      "production:receipt-two",
      "production:receipt-three",
    ]);
    assert.deepEqual(remaining, ["production:receipt-three"]);

    const manifest = await bundles.createLibraryBundle(remaining, "partial-remainder");
    assert.deepEqual(manifest.files.map((file) => file.artifactId), ["production:receipt-three"]);
  });

  it("summarizes receipts for groups larger than one sqlite chunk", async () => {
    const bigIds: string[] = [];
    for (let index = 0; index < 510; index += 1) {
      const id = `production:bulk-${index}`;
      store.upsertRenderArtifact({
        id,
        variantId: `bulk-${index}`,
        companyId: "dapital",
        pipeline: "production",
        role: "render",
        groupId: "bulk-group",
        title: id,
        filePath: path.join(root, "renders", `bulk-${index}.mp4`),
        qaStatus: "unscored",
        readyToPost: false,
        repairRound: 0,
      });
      bigIds.push(id);
    }
    store.recordRenderArtifactDownload({ artifactIds: [bigIds[0]!], kind: "single", transferId: "bulk-t1" });
    store.recordRenderArtifactDownload({ artifactIds: [bigIds[509]!], kind: "single", transferId: "bulk-t2" });
    const summaries = store.getRenderArtifactDownloadSummaries(bigIds);
    assert.equal(summaries.size, 2);
    assert.ok(summaries.has(bigIds[0]!));
    assert.ok(summaries.has(bigIds[509]!));
    assert.equal(store.filterUndownloadedArtifactIds(bigIds).length, 508);
  });
});

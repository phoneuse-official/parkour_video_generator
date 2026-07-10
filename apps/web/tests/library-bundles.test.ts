import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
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

let store: typeof import("../lib/renderArtifactStore");
let bundles: typeof import("../lib/libraryBundles");
let library: typeof import("../lib/libraryRenders");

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
  await addArtifact("production:same-a", "group:same-title", "Same title");
  await addArtifact("production:same-b", "group:same-title", "Same title");
  for (let index = 0; index < 120; index += 1) {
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
    assert.ok(firstNames.every((name) => Buffer.byteLength(name) <= 100));
    assert.ok(firstNames.every((name) => /--[a-f0-9]{16}\.mp4$/.test(name)));
  });

  it("rejects over 200 videos instead of truncating the request", async () => {
    await assert.rejects(
      bundles.createLibraryBundle(Array.from({ length: 201 }, (_, index) => `production:${index}`)),
      /at most 200 videos; received 201/,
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
    assert.equal(ids.length, 120);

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
    assert.equal(body.bundle?.count, 120);
  });

  it("keeps unindexed Remix rows out of publish-ready and strict QA filters", async () => {
    const remixPath = path.join(root, "remix.mp4");
    await writeFile(remixPath, Buffer.from("remix"));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (String(input).endsWith("/api/bootstrap")) {
        return Response.json({ jobs: [{
          id: "remix-one",
          title: "Remix one",
          status: "COMPLETED",
          finalPath: remixPath,
          updatedAt: "2030-01-01T00:00:00.000Z",
        }] });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    }) as typeof fetch;
    try {
      const page = await library.buildLibraryPage({ limit: 100 });
      const remix = page.renders.find((render) => render.id === "remix:remix-one");
      assert.equal(remix?.gate, null);
      assert.equal(remix?.readyToPost, false);
      assert.equal(page.summary.readyToPost, 122);
      assert.equal(page.summary.unscored, 1);

      const passPage = await library.buildLibraryPage({ pipeline: "all", gate: "pass", limit: 100 });
      assert.ok(passPage.renders.length > 0);
      assert.ok(passPage.renders.every((render) => render.gate === "pass"));
      assert.equal(passPage.renders.some((render) => render.pipeline === "remix"), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

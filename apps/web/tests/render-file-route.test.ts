import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";

const originalWorkerProxyToken = process.env.WORKER_PROXY_TOKEN;

beforeEach(() => { process.env.WORKER_PROXY_TOKEN = "test-internal-token"; });
afterEach(() => {
  if (originalWorkerProxyToken === undefined) delete process.env.WORKER_PROXY_TOKEN;
  else process.env.WORKER_PROXY_TOKEN = originalWorkerProxyToken;
});

describe("render file route", () => {
  it("sanitizes download filenames read from render metadata", async () => {
    const generatedDir = await mkdtemp(path.join(tmpdir(), "parkourforge-render-file-"));
    const originalGeneratedDir = process.env.GENERATED_DIR;
    process.env.GENERATED_DIR = generatedDir;

    try {
      const { getGeneratedRenderPath, getGeneratedRenderPostTextPath } = await import(
        `../lib/generatedPaths.ts?renderFile=${Date.now()}`
      );
      const variantId = "malicious-name";
      const videoPath = getGeneratedRenderPath("interviewcoder", variantId);
      const textPath = getGeneratedRenderPostTextPath("interviewcoder", variantId);
      await mkdir(path.dirname(videoPath), { recursive: true });
      await writeFile(videoPath, Buffer.from("fake mp4"));
      await writeFile(
        textPath,
        [
          "TITLE:",
          "Header safety test",
          "",
          "VIDEO:",
          "bad\"",
          "X-Injected: yes.mp4",
          "",
          "RENDERED AT:",
          "2026-06-01T00:00:00.000Z",
          "",
        ].join("\n"),
        "utf8",
      );

      const route = await import(`../app/api/render/file/route.ts?renderFile=${Date.now()}`);
      const response = await route.GET(
        new Request(
          `http://localhost/api/render/file?companyId=interviewcoder&variantId=${variantId}`,
          { headers: internalWorkerProxyHeaders() },
        ),
      );

      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "video/mp4");
      const disposition = response.headers.get("content-disposition") ?? "";
      assert.match(disposition, /^attachment; filename="/);
      assert.doesNotMatch(disposition, /[\r\n]/);
      assert.doesNotMatch(disposition, /X-Injected/);
      const filename = disposition.replace(/^attachment; filename="/, "").replace(/"$/, "");
      assert.doesNotMatch(filename, /"/);

      const readyVariantId = "ready-head-video";
      const emptyVariantId = "empty-video";
      const readyPath = getGeneratedRenderPath("interviewcoder", readyVariantId);
      const emptyPath = getGeneratedRenderPath("interviewcoder", emptyVariantId);
      await writeFile(readyPath, Buffer.from("fake mp4"));
      await writeFile(emptyPath, Buffer.alloc(0));
      const readyResponse = await route.HEAD(
        new Request(
          `http://localhost/api/render/file?companyId=interviewcoder&variantId=${readyVariantId}`,
          { method: "HEAD", headers: internalWorkerProxyHeaders() },
        ),
      );
      const emptyResponse = await route.HEAD(
        new Request(
          `http://localhost/api/render/file?companyId=interviewcoder&variantId=${emptyVariantId}`,
          { method: "HEAD", headers: internalWorkerProxyHeaders() },
        ),
      );

      assert.equal(readyResponse.status, 200);
      assert.equal(readyResponse.headers.get("content-type"), "video/mp4");
      assert.equal(readyResponse.headers.get("content-length"), "8");
      assert.equal(emptyResponse.status, 404);
      assert.match((await emptyResponse.json() as { error?: string }).error ?? "", /empty/i);
    } finally {
      if (originalGeneratedDir === undefined) {
        delete process.env.GENERATED_DIR;
      } else {
        process.env.GENERATED_DIR = originalGeneratedDir;
      }
    }
  });
});

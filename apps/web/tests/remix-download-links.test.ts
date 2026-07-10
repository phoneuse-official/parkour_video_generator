import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

import { internalWorkerProxyHeaders } from "../lib/workerProxyAccess";
import { verifySignedDownload } from "../lib/signedDownload";

const ORIGINAL = {
  ARTIFACT_DOWNLOAD_SECRET: process.env.ARTIFACT_DOWNLOAD_SECRET,
  NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE: process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE,
  PRODUCTION_WORKER_BASE_URL: process.env.PRODUCTION_WORKER_BASE_URL,
  WORKER_PROXY_TOKEN: process.env.WORKER_PROXY_TOKEN,
};

beforeEach(() => {
  process.env.ARTIFACT_DOWNLOAD_SECRET = "download-secret-that-is-long-enough-for-hmac";
  process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE = "https://worker.example";
  process.env.PRODUCTION_WORKER_BASE_URL = "";
  process.env.WORKER_PROXY_TOKEN = "internal-secret";
});

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("signed Remix download links", () => {
  it("mints only same-purpose signed Library URLs for bounded job ids", async () => {
    const route = await import("../app/api/library/remix-links/route");
    const response = await route.POST(new NextRequest("http://localhost/api/library/remix-links", {
      method: "POST",
      headers: internalWorkerProxyHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ jobIds: ["job_main", "job_main_v1", "job_main"] }),
    }));
    assert.equal(response.status, 200);
    const payload = await response.json() as { links: Record<string, string> };
    assert.deepEqual(Object.keys(payload.links), ["job_main", "job_main_v1"]);
    for (const [jobId, href] of Object.entries(payload.links)) {
      const url = new URL(href);
      assert.equal(url.origin, "https://worker.example");
      assert.equal(url.pathname, `/api/library/file/remix/${jobId}`);
      assert.equal(await verifySignedDownload(
        url.pathname,
        url.searchParams.get("expires"),
        url.searchParams.get("sig"),
      ), true);
    }
  });

  it("rejects unsafe and overlong job ids", async () => {
    const route = await import("../app/api/library/remix-links/route");
    const response = await route.POST(new NextRequest("http://localhost/api/library/remix-links", {
      method: "POST",
      headers: internalWorkerProxyHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ jobIds: ["../../etc/passwd"] }),
    }));
    assert.equal(response.status, 400);
  });
});

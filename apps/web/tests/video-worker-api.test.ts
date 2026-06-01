import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  workerProxyHeaders,
} from "../lib/workerProxyAccess";
import {
  buildBrowserVideoWorkerMediaUrl,
  buildVideoWorkerUrl,
} from "../lib/videoWorkerApi";

describe("video worker API URLs", () => {
  it("uses the same-origin worker proxy for browser download URLs", () => {
    const url = buildVideoWorkerUrl("/api/jobs/job_78c8a14a/download", {
      isBrowser: true,
      publicBase: "http://localhost:8789",
      download: true,
    });

    assert.equal(url, "/api/worker/jobs/job_78c8a14a/download?download=1");
  });

  it("adds the local proxy header for worker fetch requests", () => {
    const headers = workerProxyHeaders();

    assert.equal(headers.get(WORKER_PROXY_HEADER), WORKER_PROXY_HEADER_VALUE);
  });

  it("proxies worker media URLs returned by bootstrap", () => {
    assert.equal(
      buildBrowserVideoWorkerMediaUrl("/api/characters/stewie_clean/preview"),
      "/api/worker/characters/stewie_clean/preview",
    );
    assert.equal(
      buildBrowserVideoWorkerMediaUrl("/api/instagram-preview/DT8F5TPCRVg"),
      "/api/worker/instagram-preview/DT8F5TPCRVg",
    );
  });
});

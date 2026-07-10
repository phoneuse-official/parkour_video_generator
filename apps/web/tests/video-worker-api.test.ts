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
  videoWorkerApi,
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

  it("never builds cross-origin public worker download URLs", () => {
    assert.equal(
      videoWorkerApi.downloadJob("job_main"),
      "/api/worker/jobs/job_main/download?download=1",
    );
    const url = videoWorkerApi.downloadJobBundle(["job_main", "job_main_v1"], "0531 main remix");

    assert.equal(
      url,
      "/api/worker/jobs/download-bundle?jobIds=job_main%2Cjob_main_v1&label=0531+main+remix&mode=finals",
    );
    assert.equal(videoWorkerApi.fixUi("job_main"), "/api/worker/fix?job=job_main");
  });

  it("requests short-lived signed Remix links from the same-origin Library API", async () => {
    const originalFetch = globalThis.fetch;
    let target = "";
    let body = "";
    globalThis.fetch = (async (input, init) => {
      target = String(input);
      body = String(init?.body ?? "");
      return Response.json({
        ok: true,
        links: { job_main: "https://worker.example/api/library/file/remix/job_main?expires=1&sig=x" },
      });
    }) as typeof fetch;
    try {
      const links = await videoWorkerApi.remixDownloadLinks(["job_main"]);
      assert.equal(target, "/api/library/remix-links");
      assert.deepEqual(JSON.parse(body), { jobIds: ["job_main"] });
      assert.match(links.job_main ?? "", /\/api\/library\/file\/remix\/job_main/);
    } finally {
      globalThis.fetch = originalFetch;
    }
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

  it("uses worker JSON error messages for failed uploads", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "Upload failed while processing the video." }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    try {
      await assert.rejects(
        () => videoWorkerApi.uploadVideo(new File(["fake"], "clip.mp4", { type: "video/mp4" })),
        /Upload failed while processing the video/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("falls back to local upload when the worker returns a legacy plain 500", async () => {
    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      calls.push(String(input));
      if (calls.length === 1) {
        return new Response("Internal Server Error", {
          status: 500,
          headers: { "Content-Type": "text/plain" },
        });
      }
      return new Response(
        JSON.stringify({
          inputType: "upload",
          inputValue: "clip.mp4",
          sourceVideos: [
            {
              id: "upload_video_test",
              sourceType: "upload",
              sourceLabel: "Local file",
              sourceRef: "upload:clip.mp4",
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }) as typeof fetch;

    try {
      const body = await videoWorkerApi.uploadVideo(
        new File(["fake"], "clip.mp4", { type: "video/mp4" }),
      );

      assert.equal(calls.length, 2);
      assert.match(calls[0] ?? "", /\/api\/intake\/upload$/);
      assert.equal(calls[1], "/api/local-upload");
      assert.equal((body as { inputType?: string }).inputType, "upload");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("uses a readable fallback when both upload paths return non-JSON failures", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response("<html>Internal Server Error</html>", {
        status: 500,
        headers: { "Content-Type": "text/html" },
      })) as typeof fetch;

    try {
      await assert.rejects(
        () => videoWorkerApi.uploadVideo(new File(["fake"], "clip.mp4", { type: "video/mp4" })),
        /Upload failed with HTTP 500/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

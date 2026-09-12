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

  it("loads and refreshes automatic Remix sources through worker API routes", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = (async (input, init) => {
      calls.push({ url: String(input), method: String(init?.method ?? "GET") });
      return Response.json({ ok: true, sources: [], profiles: [], refreshing: false });
    }) as typeof fetch;
    try {
      await videoWorkerApi.getRemixSources(30);
      await videoWorkerApi.refreshRemixSources(30);
      assert.deepEqual(calls, [
        { url: "http://localhost:8789/api/remix/sources?limit=30", method: "GET" },
        { url: "http://localhost:8789/api/remix/sources/refresh?limit=30", method: "POST" },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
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

  it("uploads browser source videos directly to the VPS with a signed ticket", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = globalThis.window;
    const file = new File(["source-video-bytes"], "source.mp4", { type: "video/mp4" });
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
    globalThis.fetch = (async (input, init) => {
      calls.push({ url: String(input), init });
      if (calls.length === 1) {
        return Response.json({
          ok: true,
          uploadUrl: "https://video.example/api/direct-upload/source",
          token: "source-ticket",
          expiresAt: "2026-09-12T00:00:00Z",
        });
      }
      return Response.json({ inputType: "upload", inputValue: "source.mp4", sourceVideos: [{ id: "upload_1" }] });
    }) as typeof fetch;
    try {
      const result = await videoWorkerApi.uploadVideo(file) as { inputType?: string };
      assert.equal(result.inputType, "upload");
      assert.equal(calls[0]?.url, "/api/uploads/source-ticket");
      assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
        fileName: "source.mp4",
        contentType: "video/mp4",
        fileBytes: file.size,
      });
      assert.equal(calls[1]?.url, "https://video.example/api/direct-upload/source");
      assert.equal(calls[1]?.init?.method, "PUT");
      assert.equal(calls[1]?.init?.body, file);
      assert.equal(new Headers(calls[1]?.init?.headers).get("Authorization"), "Bearer source-ticket");
      assert.equal(calls[1]?.init?.credentials, "omit");
    } finally {
      globalThis.fetch = originalFetch;
      Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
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

  it("uploads hard ads with a small ticket request followed by a raw direct PUT", async () => {
    const originalFetch = globalThis.fetch;
    const file = new File(["hard-ad-bytes"], "cta.mp4", { type: "video/mp4" });
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (input, init) => {
      calls.push({ url: String(input), init });
      if (calls.length === 1) {
        return Response.json({
          ok: true,
          uploadUrl: "https://video.example/api/direct-upload/hard-ad",
          token: "signed-ticket",
          expiresAt: "2026-07-11T00:00:00Z",
        });
      }
      return Response.json({
        ok: true,
        hardAd: { id: "ad_direct", label: "CTA", enabled: true },
        hardAds: [{ id: "ad_direct", label: "CTA", enabled: true }],
      });
    }) as typeof fetch;

    try {
      const result = await videoWorkerApi.uploadHardAd(file, {
        label: "CTA",
        brand: "Brand",
        variant: "v1",
      });

      assert.equal(result.hardAd.id, "ad_direct");
      assert.equal(calls.length, 2);
      assert.equal(calls[0]?.url, "/api/uploads/hard-ad-ticket");
      assert.equal(calls[0]?.init?.method, "POST");
      assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
        fileName: "cta.mp4",
        contentType: "video/mp4",
        fileBytes: file.size,
        label: "CTA",
        brand: "Brand",
        variant: "v1",
      });
      assert.equal(calls[1]?.url, "https://video.example/api/direct-upload/hard-ad");
      assert.equal(calls[1]?.init?.method, "PUT");
      assert.equal(calls[1]?.init?.body, file);
      assert.equal(new Headers(calls[1]?.init?.headers).get("Authorization"), "Bearer signed-ticket");
      assert.equal(new Headers(calls[1]?.init?.headers).get("Content-Type"), "video/mp4");
      assert.equal(calls[1]?.init?.credentials, "omit");
      assert.equal(calls.some((call) => call.url.includes("/api/worker/hard-ads/upload")), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("never falls back through Vercel when a direct hard-ad PUT fails", async () => {
    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      calls.push(String(input));
      if (calls.length === 1) {
        return Response.json({
          ok: true,
          uploadUrl: "https://video.example/api/direct-upload/hard-ad",
          token: "signed-ticket",
          expiresAt: "2026-07-11T00:00:00Z",
        });
      }
      return Response.json({ error: "Hard-ad upload ticket has already been used." }, { status: 409 });
    }) as typeof fetch;

    try {
      await assert.rejects(
        () => videoWorkerApi.uploadHardAd(
          new File(["hard-ad"], "cta.mp4", { type: "video/mp4" }),
          { label: "CTA" },
        ),
        /already been used/,
      );
      assert.deepEqual(calls, [
        "/api/uploads/hard-ad-ticket",
        "https://video.example/api/direct-upload/hard-ad",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not send the file anywhere when hard-ad ticket issuance fails", async () => {
    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      calls.push(String(input));
      return Response.json({ error: "Direct upload target is not configured." }, { status: 503 });
    }) as typeof fetch;

    try {
      await assert.rejects(
        () => videoWorkerApi.uploadHardAd(
          new File(["hard-ad"], "cta.mp4", { type: "video/mp4" }),
          { label: "CTA" },
        ),
        /Direct upload target is not configured/,
      );
      assert.deepEqual(calls, ["/api/uploads/hard-ad-ticket"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

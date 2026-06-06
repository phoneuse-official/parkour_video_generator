import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fetchMedia, isPublicIpAddress } from "../lib/_node/mediaDownload";

describe("node media download safety", () => {
  const originalFetch = globalThis.fetch;

  async function withMockFetch<T>(
    mockFetch: typeof fetch,
    action: () => Promise<T>,
  ): Promise<T> {
    globalThis.fetch = mockFetch;
    try {
      return await action();
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  it("downloads media from a public literal IP", async () => {
    let calls = 0;
    const result = await withMockFetch(
      (async () => {
        calls += 1;
        return new Response(Buffer.from("mp4"), {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }) as typeof fetch,
      () => fetchMedia("http://93.184.216.34/video.mp4"),
    );

    assert.equal(calls, 1);
    assert.equal(result?.mimeType, "video/mp4");
    assert.equal(result?.bytes.toString(), "mp4");
  });

  it("rejects loopback, private, link-local, and metadata addresses before fetch", async () => {
    const blocked = [
      "http://localhost/video.mp4",
      "http://127.0.0.1/video.mp4",
      "http://10.0.0.5/video.mp4",
      "http://169.254.169.254/latest/meta-data/video.mp4",
      "http://[::1]/video.mp4",
    ];

    for (const url of blocked) {
      await withMockFetch(
        (async () => {
          throw new Error(`fetch should not be called for ${url}`);
        }) as typeof fetch,
        async () => {
          assert.equal(await fetchMedia(url), null);
        },
      );
    }
  });

  it("does not follow redirects to private hosts", async () => {
    const calls: string[] = [];
    const result = await withMockFetch(
      (async (input) => {
        calls.push(String(input));
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/private.mp4" },
        });
      }) as typeof fetch,
      () => fetchMedia("http://93.184.216.34/video.mp4"),
    );

    assert.equal(result, null);
    assert.deepEqual(calls, ["http://93.184.216.34/video.mp4"]);
  });

  it("keeps the existing max-size boundary", async () => {
    const result = await withMockFetch(
      (async () =>
        new Response(Buffer.from("too large"), {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "content-length": "9",
          },
        })) as typeof fetch,
      () => fetchMedia("http://93.184.216.34/video.mp4", { maxBytes: 8 }),
    );

    assert.equal(result, null);
  });

  it("classifies public and non-public IP boundaries", () => {
    assert.equal(isPublicIpAddress("93.184.216.34"), true);
    assert.equal(isPublicIpAddress("127.0.0.1"), false);
    assert.equal(isPublicIpAddress("10.0.0.5"), false);
    assert.equal(isPublicIpAddress("169.254.169.254"), false);
    assert.equal(isPublicIpAddress("::1"), false);
  });
});

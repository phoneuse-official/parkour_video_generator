import assert from "node:assert/strict";
import test from "node:test";

import { downloadPublicBytes, isPublicIpAddress, UnsafeRemoteDownloadError } from "@/lib/_node/safeRemoteDownload";
import { authorizedGeminiDownloadUrl } from "@/lib/_node/videoGenClient";

const publicResolver = async () => [{ address: "93.184.216.34", family: 4 }];

test("rejects private and special IP ranges", () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.2", "::1", "fc00::1", "fe80::1"]) {
    assert.equal(isPublicIpAddress(address), false, address);
  }
  assert.equal(isPublicIpAddress("93.184.216.34"), true);
  assert.equal(isPublicIpAddress("2606:4700:4700::1111"), true);
});

test("rejects URLs whose DNS result is private before fetching", async () => {
  let fetched = false;
  await assert.rejects(
    downloadPublicBytes("https://cdn.example/video.mp4", {
      maxBytes: 100,
      resolveHost: async () => [{ address: "10.0.0.4", family: 4 }],
      fetchImpl: async () => {
        fetched = true;
        return new Response("no");
      },
    }),
    UnsafeRemoteDownloadError,
  );
  assert.equal(fetched, false);
});

test("validates every redirect target", async () => {
  let calls = 0;
  await assert.rejects(
    downloadPublicBytes("https://cdn.example/video.mp4", {
      maxBytes: 100,
      resolveHost: async (hostname) => [{ address: hostname === "internal.example" ? "127.0.0.1" : "93.184.216.34", family: 4 }],
      fetchImpl: async () => {
        calls += 1;
        return new Response(null, { status: 302, headers: { location: "http://internal.example/secret" } });
      },
    }),
    UnsafeRemoteDownloadError,
  );
  assert.equal(calls, 1);
});

test("stops a chunked response when it exceeds the byte limit", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.enqueue(new Uint8Array([4, 5, 6]));
      controller.close();
    },
  });
  await assert.rejects(
    downloadPublicBytes("https://cdn.example/video.mp4", {
      maxBytes: 5,
      resolveHost: publicResolver,
      allowedContentTypePrefixes: ["video/"],
      fetchImpl: async () => new Response(stream, { headers: { "content-type": "video/mp4" } }),
    }),
    /exceeded the configured limit/,
  );
});

test("downloads a valid bounded video response", async () => {
  const bytes = await downloadPublicBytes("https://cdn.example/video.mp4", {
    maxBytes: 10,
    resolveHost: publicResolver,
    allowedHostnames: ["cdn.example"],
    allowedContentTypePrefixes: ["video/"],
    fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "video/mp4", "content-length": "3" } }),
  });
  assert.deepEqual([...bytes], [1, 2, 3]);
});

test("never appends the Gemini API key to a provider-returned foreign host", () => {
  assert.throws(
    () => authorizedGeminiDownloadUrl("https://attacker.example/video.mp4", "https://generativelanguage.googleapis.com", "secret"),
    /configured Gemini API host/,
  );
  const authorized = authorizedGeminiDownloadUrl(
    "https://generativelanguage.googleapis.com/v1beta/files/123:download?alt=media",
    "https://generativelanguage.googleapis.com",
    "secret",
  );
  assert.equal(new URL(authorized.url).searchParams.get("key"), "secret");
});

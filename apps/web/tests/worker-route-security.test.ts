import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const ORIGINAL = {
  NODE_ENV: process.env.NODE_ENV,
  WORKER_PROXY_TOKEN: process.env.WORKER_PROXY_TOKEN,
  VIDEO_WORKER_BASE: process.env.VIDEO_WORKER_BASE,
  PRODUCTION_WORKER_BASE_URL: process.env.PRODUCTION_WORKER_BASE_URL,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function setEnv(name: string, value: string) {
  process.env[name] = value;
}

describe("worker Route Handler boundary", () => {
  it("rejects a forged localhost request before contacting the Python worker", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "proxy-secret";
    const route = await import("../app/api/worker/[...path]/route");
    const originalFetch = globalThis.fetch;
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return Response.json({ ok: true });
    }) as typeof fetch;
    try {
      const response = await route.GET(
        new Request("http://localhost/api/worker/health"),
        { params: Promise.resolve({ path: ["health"] }) },
      );
      assert.equal(response.status, 403);
      assert.equal(called, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("forwards only the server-configured token on a trusted hop", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "proxy-secret";
    process.env.VIDEO_WORKER_BASE = "http://127.0.0.1:8789";
    const route = await import("../app/api/worker/[...path]/route");
    const originalFetch = globalThis.fetch;
    let forwarded = "";
    globalThis.fetch = (async (_input, init) => {
      forwarded = new Headers(init?.headers).get("X-ParkourForge-Worker-Proxy-Token") ?? "";
      return Response.json({ ok: true });
    }) as typeof fetch;
    try {
      const response = await route.GET(
        new Request("https://app.example/api/worker/health", {
          headers: { "X-ParkourForge-Worker-Proxy-Token": "proxy-secret" },
        }),
        { params: Promise.resolve({ path: ["health"] }) },
      );
      assert.equal(response.status, 200);
      assert.equal(forwarded, "proxy-secret");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("strips hop-by-hop request headers before forwarding a streamed write", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "proxy-secret";
    process.env.VIDEO_WORKER_BASE = "http://127.0.0.1:8789";
    const route = await import("../app/api/worker/[...path]/route");
    const originalFetch = globalThis.fetch;
    let forwardedHeaders = new Headers();
    let forwardedBody = "";
    globalThis.fetch = (async (_input, init) => {
      forwardedHeaders = new Headers(init?.headers);
      forwardedBody = init?.body ? await new Response(init.body).text() : "";
      return Response.json({ accepted: true }, { status: 202 });
    }) as typeof fetch;
    try {
      const response = await route.POST(
        new Request("https://app.example/api/worker/jobs", {
          method: "POST",
          headers: {
            Connection: "keep-alive, x-private-hop",
            "Content-Type": "application/json",
            "Keep-Alive": "timeout=5",
            TE: "trailers",
            Trailer: "x-checksum",
            "Transfer-Encoding": "chunked",
            Upgrade: "websocket",
            "X-ParkourForge-Worker-Proxy-Token": "proxy-secret",
            "X-Private-Hop": "drop-me",
          },
          body: '{"job":"remix"}',
        }),
        { params: Promise.resolve({ path: ["jobs"] }) },
      );

      assert.equal(response.status, 202);
      for (const name of [
        "connection",
        "keep-alive",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
        "x-private-hop",
      ]) {
        assert.equal(forwardedHeaders.get(name), null, `${name} must not cross the proxy hop`);
      }
      assert.equal(forwardedHeaders.get("content-type"), "application/json");
      assert.equal(forwardedBody, '{"job":"remix"}');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("preserves byte ranges while streaming a source-video preview", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "proxy-secret";
    process.env.VIDEO_WORKER_BASE = "http://127.0.0.1:8789";
    const route = await import("../app/api/worker/[...path]/route");
    const originalFetch = globalThis.fetch;
    let forwardedRange = "";
    globalThis.fetch = (async (_input, init) => {
      forwardedRange = new Headers(init?.headers).get("range") ?? "";
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Range": "bytes 0-3/100",
          "Content-Type": "video/mp4",
        },
      });
    }) as typeof fetch;
    try {
      const response = await route.GET(
        new Request("https://app.example/api/worker/instagram-preview/REEL123", {
          headers: {
            Range: "bytes=0-3",
            "X-ParkourForge-Worker-Proxy-Token": "proxy-secret",
          },
        }),
        { params: Promise.resolve({ path: ["instagram-preview", "REEL123"] }) },
      );
      assert.equal(forwardedRange, "bytes=0-3");
      assert.equal(response.status, 206);
      assert.equal(response.headers.get("accept-ranges"), "bytes");
      assert.equal(response.headers.get("content-range"), "bytes 0-3/100");
      assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3, 4]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("proxies and rewrites the authenticated Fix Editor under /api/worker", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "proxy-secret";
    process.env.VIDEO_WORKER_BASE = "http://127.0.0.1:8789";
    const route = await import("../app/api/worker/[...path]/route");
    const originalFetch = globalThis.fetch;
    let target = "";
    globalThis.fetch = (async (input) => {
      target = String(input);
      return new Response(
        '<link href="/static/fix.css"><script src="/static/fix.js"></script><span>/api/jobs/job-1</span>',
        { headers: { "Content-Type": "text/html" } },
      );
    }) as typeof fetch;
    try {
      const response = await route.GET(
        new Request("https://app.example/api/worker/fix?job=job-1", {
          headers: { "X-ParkourForge-Worker-Proxy-Token": "proxy-secret" },
        }),
        { params: Promise.resolve({ path: ["fix"] }) },
      );
      const body = await response.text();
      assert.equal(target, "http://127.0.0.1:8789/fix?job=job-1");
      assert.match(body, /\/api\/worker\/static\/fix\.js/);
      assert.match(body, /\/api\/worker\/jobs\/job-1/);
      assert.doesNotMatch(body, /(?:href|src)="\/static\//);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("adds the local write marker to Fix Editor fetches without exposing the shared token", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "proxy-secret";
    const route = await import("../app/api/worker/[...path]/route");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(
      'fetch(`/api/jobs/${state.jobId}/fix-status`);',
      { headers: { "Content-Type": "application/javascript" } },
    )) as typeof fetch;
    try {
      const response = await route.GET(
        new Request("https://app.example/api/worker/static/fix.js", {
          headers: { "X-ParkourForge-Worker-Proxy-Token": "proxy-secret" },
        }),
        { params: Promise.resolve({ path: ["static", "fix.js"] }) },
      );
      const body = await response.text();
      assert.match(body, /X-ParkourForge-Worker-Proxy/);
      assert.match(body, /\/api\/worker\/jobs/);
      assert.doesNotMatch(body, /proxy-secret/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("audits a worker write once without forwarding the audit id to the VPS tier", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "proxy-secret";
    process.env.PRODUCTION_WORKER_BASE_URL = "https://worker.example";
    const route = await import("../app/api/worker/[...path]/route");
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; headers: Headers; body: string }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls.push({
        url,
        headers: new Headers(init?.headers),
        body: init?.body ? await new Response(init.body).text() : "",
      });
      return url.endsWith("/api/internal/operator-audit")
        ? Response.json({ ok: true })
        : Response.json({ accepted: true }, { status: 202 });
    }) as typeof fetch;
    try {
      const response = await route.POST(
        new Request("https://app.example/api/worker/jobs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-ParkourForge-Worker-Proxy-Token": "proxy-secret",
            "X-ParkourForge-Operator-Email": "operator@example.com",
            "X-ParkourForge-Audit-Id": "audit-worker-write",
            "X-ParkourForge-Audit-Started-At": new Date(Date.now() - 10).toISOString(),
          },
          body: "{}",
        }),
        { params: Promise.resolve({ path: ["jobs"] }) },
      );
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.equal(response.status, 202);
      assert.equal(calls.length, 2);
      assert.equal(calls[0]?.url, "https://worker.example/api/worker/jobs");
      assert.equal(calls[0]?.headers.get("X-ParkourForge-Audit-Id"), null);
      assert.equal(calls[0]?.headers.get("X-ParkourForge-Audit-Started-At"), null);
      assert.equal(calls[1]?.url, "https://worker.example/api/internal/operator-audit");
      const audit = JSON.parse(calls[1]?.body ?? "{}") as { id?: string; status?: number };
      assert.equal(audit.id, "audit-worker-write");
      assert.equal(audit.status, 202);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

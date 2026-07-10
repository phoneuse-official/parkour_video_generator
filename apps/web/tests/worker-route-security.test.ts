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
});

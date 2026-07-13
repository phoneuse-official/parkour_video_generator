import assert from "node:assert/strict";
import { after, before, it } from "node:test";

import { NextRequest } from "next/server";

const environment = process.env as Record<string, string | undefined>;
const originalEnvironment = {
  NODE_ENV: environment.NODE_ENV,
  PRODUCTION_WORKER_BASE_URL: environment.PRODUCTION_WORKER_BASE_URL,
  WORKER_PROXY_TOKEN: environment.WORKER_PROXY_TOKEN,
};

const workerToken = "exclusive-render-download-proxy-secret";
const originalFetch = globalThis.fetch;
let downloadRoute: typeof import("../app/api/clients/[clientId]/renders/download/route");

before(async () => {
  environment.NODE_ENV = "production";
  environment.PRODUCTION_WORKER_BASE_URL = "https://worker.example/internal";
  environment.WORKER_PROXY_TOKEN = workerToken;
  downloadRoute = await import("../app/api/clients/[clientId]/renders/download/route");
});

after(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete environment[key];
    else environment[key] = value;
  }
});

it("proxies one authenticated run download to the same worker route without fetching raw render URLs", async () => {
  const tarBody = Buffer.from("proxied-authoritative-tar-body");
  const calls: Array<{ url: string; headers: Headers; method: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: new Headers(init?.headers),
      method: init?.method ?? "GET",
    });
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(tarBody.subarray(0, 9));
        controller.enqueue(tarBody.subarray(9));
        controller.close();
      },
    }), {
      status: 200,
      headers: {
        "Content-Type": "application/x-tar",
        "Content-Disposition": "attachment; filename=\"dapital-run-3-videos.tar\"",
        "Cache-Control": "no-store",
        "X-Render-Count": "3",
      },
    });
  }) as typeof fetch;

  const unsupported = await downloadRoute.GET(new NextRequest(
    "https://app.example/api/clients/unknown/renders/download?runId=run_123",
    { headers: { "X-ParkourForge-Worker-Proxy-Token": workerToken } },
  ), { params: Promise.resolve({ clientId: "unknown" }) });
  assert.equal(unsupported.status, 400);
  assert.equal(calls.length, 0);

  const response = await downloadRoute.GET(new NextRequest(
    "https://app.example/api/clients/dapital/renders/download?runId=run_123&limit=17",
    { headers: { "X-ParkourForge-Worker-Proxy-Token": workerToken } },
  ), { params: Promise.resolve({ clientId: "dapital" }) });

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]?.url,
    "https://worker.example/api/clients/dapital/renders/download?runId=run_123&limit=17",
  );
  assert.equal(calls[0]?.method, "GET");
  assert.equal(calls[0]?.headers.get("X-ParkourForge-Worker-Proxy-Token"), workerToken);
  assert.equal(calls.some((call) => call.url.includes("/generated/renders/")), false);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/x-tar");
  assert.equal(
    response.headers.get("content-disposition"),
    "attachment; filename=\"dapital-run-3-videos.tar\"",
  );
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-render-count"), "3");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), tarBody);
});

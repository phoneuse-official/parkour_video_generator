import assert from "node:assert/strict";
import { it } from "node:test";

it("proxies operator analysis to the configured VPS with the worker token", async () => {
  process.env.PRODUCTION_WORKER_BASE_URL = "https://worker.example/internal";
  process.env.WORKER_PROXY_TOKEN = "proxy-secret";
  const { proxyToProductionWorker } = await import("../lib/productionWorkerProxy");
  const originalFetch = globalThis.fetch;
  let target = "";
  let token = "";
  let body = "";
  globalThis.fetch = async (input, init) => {
    target = String(input);
    token = new Headers(init?.headers).get("X-ParkourForge-Worker-Proxy-Token") ?? "";
    body = await new Response(init?.body).text();
    return Response.json({ headline: "from-vps" });
  };

  try {
    const response = await proxyToProductionWorker(
      new Request("https://app.example/api/command-center/operator?force=1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ overview: { workload: {} } }),
      }),
      "/api/command-center/operator",
    );

    assert.ok(response);
    assert.equal(target, "https://worker.example/api/command-center/operator?force=1");
    assert.equal(token, "proxy-secret");
    assert.deepEqual(JSON.parse(body), { overview: { workload: {} } });
    assert.deepEqual(await response.json(), { headline: "from-vps" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

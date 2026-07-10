import assert from "node:assert/strict";
import { it } from "node:test";

import { OPERATOR_EMAIL_HEADER } from "../lib/operatorAuth";
import {
  OPERATOR_AUDIT_ID_HEADER,
  OPERATOR_AUDIT_STARTED_HEADER,
} from "../lib/operatorAuditRemote";

const originalNodeEnv = process.env.NODE_ENV;

function setEnv(name: string, value: string) {
  process.env[name] = value;
}

function restoreNodeEnv() {
  const key: string = "NODE_ENV";
  if (originalNodeEnv === undefined) delete process.env[key];
  else process.env[key] = originalNodeEnv;
}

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
        headers: {
          "Content-Type": "application/json",
          "X-ParkourForge-Worker-Proxy-Token": "proxy-secret",
        },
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

it("does not turn an unauthenticated production request into an authenticated VPS hop", async () => {
  setEnv("NODE_ENV", "production");
  process.env.PRODUCTION_WORKER_BASE_URL = "https://worker.example/internal";
  process.env.WORKER_PROXY_TOKEN = "proxy-secret";
  const { proxyToProductionWorker } = await import("../lib/productionWorkerProxy");
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = (async () => {
    called = true;
    return Response.json({ ok: true });
  }) as typeof fetch;

  try {
    const response = await proxyToProductionWorker(
      new Request("https://app.example/api/render", { method: "POST", body: "{}" }),
      "/api/render",
    );
    assert.equal(response?.status, 403);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
    restoreNodeEnv();
  }
});

it("records the final denial when the production hop fails closed", async () => {
  setEnv("NODE_ENV", "production");
  process.env.PRODUCTION_WORKER_BASE_URL = "https://worker.example/internal";
  process.env.WORKER_PROXY_TOKEN = "proxy-secret";
  const { proxyToProductionWorker } = await import("../lib/productionWorkerProxy");
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      body: init?.body ? await new Response(init.body).text() : "",
    });
    return Response.json({ ok: true });
  }) as typeof fetch;

  try {
    const response = await proxyToProductionWorker(
      new Request("https://app.example/api/render", {
        method: "POST",
        headers: {
          [OPERATOR_EMAIL_HEADER]: "operator@example.com",
          [OPERATOR_AUDIT_ID_HEADER]: "audit-denied-hop",
          [OPERATOR_AUDIT_STARTED_HEADER]: new Date(Date.now() - 10).toISOString(),
        },
        body: "{}",
      }),
      "/api/render",
    );

    assert.equal(response?.status, 403);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://worker.example/internal/api/internal/operator-audit");
    const audit = JSON.parse(calls[0]?.body ?? "{}") as { id?: string; status?: number };
    assert.equal(audit.id, "audit-denied-hop");
    assert.equal(audit.status, 403);
  } finally {
    globalThis.fetch = originalFetch;
    restoreNodeEnv();
  }
});

it("records the final production response status for the proxy audit id", async () => {
  setEnv("NODE_ENV", "production");
  process.env.PRODUCTION_WORKER_BASE_URL = "https://worker.example/internal";
  process.env.WORKER_PROXY_TOKEN = "proxy-secret";
  const { proxyToProductionWorker } = await import("../lib/productionWorkerProxy");
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? await new Response(init.body).text() : "" });
    if (url.endsWith("/api/internal/operator-audit")) return Response.json({ ok: true });
    return Response.json({ accepted: true }, { status: 202 });
  }) as typeof fetch;

  try {
    const response = await proxyToProductionWorker(
      new Request("https://app.example/api/render", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-ParkourForge-Worker-Proxy-Token": "proxy-secret",
          [OPERATOR_EMAIL_HEADER]: "operator@example.com",
          [OPERATOR_AUDIT_ID_HEADER]: "audit-final-status",
          [OPERATOR_AUDIT_STARTED_HEADER]: new Date(Date.now() - 10).toISOString(),
        },
        body: "{}",
      }),
      "/api/render",
    );

    assert.equal(response?.status, 202);
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.url, "https://worker.example/internal/api/internal/operator-audit");
    const audit = JSON.parse(calls[1]?.body ?? "{}") as { id?: string; status?: number; durationMs?: number };
    assert.equal(audit.id, "audit-final-status");
    assert.equal(audit.status, 202);
    assert.ok((audit.durationMs ?? -1) >= 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreNodeEnv();
  }
});

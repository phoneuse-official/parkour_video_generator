import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { mergeOperatorAuditEvents } from "../lib/operatorAudit";
import {
  OPERATOR_AUDIT_ID_HEADER,
  OPERATOR_AUDIT_STARTED_HEADER,
  beginOperatorAudit,
  completedOperatorAudit,
  completedStandaloneOperatorAudit,
  withOperatorAuditCompletion,
} from "../lib/operatorAuditRemote";
import { OPERATOR_EMAIL_HEADER } from "../lib/operatorAuth";

test("operator audit merges start and completion into one event with final status", () => {
  const events = mergeOperatorAuditEvents([
    {
      id: "audit-1",
      at: "2026-07-10T08:00:00.000Z",
      operator: "operator@example.com",
      method: "POST",
      path: "/api/render",
    },
    {
      id: "audit-1",
      at: "2026-07-10T08:00:00.000Z",
      completedAt: "2026-07-10T08:00:01.250Z",
      durationMs: 1_250,
      operator: "operator@example.com",
      method: "POST",
      path: "/api/render",
      status: 202,
    },
  ]);

  assert.equal(events.length, 1);
  assert.equal(events[0]?.status, 202);
  assert.equal(events[0]?.durationMs, 1_250);
  assert.equal(events[0]?.at, "2026-07-10T08:00:00.000Z");
});

test("completion event is built only from proxy-injected audit headers", () => {
  const request = new Request("https://example.test/api/projects?mode=create", {
    method: "POST",
    headers: {
      [OPERATOR_AUDIT_ID_HEADER]: "audit-2",
      [OPERATOR_AUDIT_STARTED_HEADER]: new Date(Date.now() - 25).toISOString(),
      [OPERATOR_EMAIL_HEADER]: "operator@example.com",
    },
  });
  const event = completedOperatorAudit(request, 400);
  assert.equal(event?.id, "audit-2");
  assert.equal(event?.status, 400);
  assert.equal(event?.path, "/api/projects?mode=create");
  assert.ok((event?.durationMs ?? -1) >= 0);
});

test("standalone auth completion keeps one id and records final status", () => {
  const started = beginOperatorAudit(
    new Request("https://example.test/api/auth/login", { method: "POST" }),
    "unauthenticated",
  );
  const event = completedStandaloneOperatorAudit(started, 200, "operator@example.com");
  assert.equal(event.id, started.id);
  assert.equal(event.operator, "operator@example.com");
  assert.equal(event.status, 200);
  assert.ok(event.completedAt);
  assert.ok((event.durationMs ?? -1) >= 0);
});

test("Route Handler completion posts actual status without accepting forged auth audit headers", async () => {
  const originalBase = process.env.PRODUCTION_WORKER_BASE_URL;
  const originalToken = process.env.WORKER_PROXY_TOKEN;
  const originalFetch = globalThis.fetch;
  const posted: Array<Record<string, unknown>> = [];
  process.env.PRODUCTION_WORKER_BASE_URL = "https://worker.example";
  process.env.WORKER_PROXY_TOKEN = "test-worker-token";
  globalThis.fetch = async (_input, init) => {
    posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(null, { status: 200 });
  };
  try {
    const request = new Request("https://example.test/api/social/transform", {
      method: "POST",
      headers: {
        [OPERATOR_AUDIT_ID_HEADER]: "audit-route-handler",
        [OPERATOR_AUDIT_STARTED_HEADER]: new Date(Date.now() - 10).toISOString(),
        [OPERATOR_EMAIL_HEADER]: "operator@example.com",
      },
    });
    const response = await withOperatorAuditCompletion(
      request,
      () => new Response(null, { status: 422 }),
    );
    assert.equal(response.status, 422);
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.id, "audit-route-handler");
    assert.equal(posted[0]?.status, 422);

    let operator = "unauthenticated";
    const forgedAuthRequest = new Request("https://example.test/api/auth/login", {
      method: "POST",
      headers: {
        [OPERATOR_AUDIT_ID_HEADER]: "browser-controlled-id",
        [OPERATOR_AUDIT_STARTED_HEADER]: new Date(Date.now() - 10).toISOString(),
        [OPERATOR_EMAIL_HEADER]: "attacker@example.com",
      },
    });
    const authResponse = await withOperatorAuditCompletion(
      forgedAuthRequest,
      () => {
        operator = "operator@example.com";
        return new Response(null, { status: 200 });
      },
      { standaloneOperator: () => operator },
    );
    assert.equal(authResponse.status, 200);
    assert.equal(posted.length, 2);
    assert.notEqual(posted[1]?.id, "browser-controlled-id");
    assert.equal(posted[1]?.operator, "operator@example.com");
    assert.equal(posted[1]?.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBase === undefined) delete process.env.PRODUCTION_WORKER_BASE_URL;
    else process.env.PRODUCTION_WORKER_BASE_URL = originalBase;
    if (originalToken === undefined) delete process.env.WORKER_PROXY_TOKEN;
    else process.env.WORKER_PROXY_TOKEN = originalToken;
  }
});

async function routeFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? routeFiles(target) : [target];
  }));
  return nested.flat().filter((file) => file.endsWith(`${path.sep}route.ts`));
}

test("every operator-facing mutating Route Handler has a completion path", async () => {
  const apiRoot = path.resolve(import.meta.dirname, "../app/api");
  const inheritedCompletion = new Set(["linkedin/extract/route.ts"]);
  const uncovered: string[] = [];
  for (const file of await routeFiles(apiRoot)) {
    const source = await readFile(file, "utf8");
    if (!/export\s+(?:async\s+function|const)\s+(?:POST|PUT|PATCH|DELETE)\b/.test(source)) continue;
    const relative = path.relative(apiRoot, file);
    if (relative === "internal/operator-audit/route.ts") continue;
    if (inheritedCompletion.has(relative)) continue;
    if (relative === "auth/login/route.ts" || relative === "auth/logout/route.ts") {
      if (!source.includes("standaloneOperator")) uncovered.push(relative);
      continue;
    }
    if (source.includes("proxyToProductionWorker")) continue;
    if (source.includes("withOperatorAuditCompletion")) continue;
    uncovered.push(relative);
  }
  assert.deepEqual(uncovered, []);
});

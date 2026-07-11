import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { mergeOperatorAuditEvents } from "../lib/operatorAudit";
import {
  OPERATOR_AUDIT_ID_HEADER,
  OPERATOR_AUDIT_STARTED_HEADER,
  beginOperatorAudit,
  completedOperatorAudit,
  completedStandaloneOperatorAudit,
  auditedOperatorRoute,
  withOperatorAuditCompletion,
} from "../lib/operatorAuditRemote";
import { OPERATOR_EMAIL_HEADER } from "../lib/operatorAuth";

const execFileAsync = promisify(execFile);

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

test("explicit VPS local audit sink persists into the configured generated history", async (t) => {
  const generatedDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-audit-local-"));
  t.after(() => rm(generatedDir, { recursive: true, force: true }));
  const moduleUrl = pathToFileURL(
    path.resolve(import.meta.dirname, "../lib/operatorAuditRemote.ts"),
  ).href;
  const script = `
    const { postRemoteOperatorAudit } = await import(${JSON.stringify(moduleUrl)});
    const ok = await postRemoteOperatorAudit({
      id: "audit-local-sink",
      at: "2026-07-10T10:00:00.000Z",
      completedAt: "2026-07-10T10:00:00.125Z",
      durationMs: 125,
      operator: "operator@example.com",
      method: "POST",
      path: "/api/projects",
      status: 201
    });
    if (!ok) throw new Error("local audit append failed");
  `;
  await execFileAsync(process.execPath, [
    "--conditions=react-server",
    "--import",
    "tsx",
    "--input-type=module",
    "--eval",
    script,
  ], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      GENERATED_DIR: generatedDir,
      PARKOURFORGE_OPERATOR_AUDIT_LOCAL: "1",
      PRODUCTION_WORKER_BASE_URL: "",
      WORKER_PROXY_TOKEN: "",
    },
  });

  const rows = (await readFile(
    path.join(generatedDir, "history", "operator-audit.ndjson"),
    "utf8",
  )).trim().split("\n");
  assert.equal(rows.length, 1);
  const event = JSON.parse(rows[0] ?? "{}") as Record<string, unknown>;
  assert.equal(event.id, "audit-local-sink");
  assert.equal(event.status, 201);
  assert.equal(event.durationMs, 125);
});

test("Vercel audit diagnostics proxy to the authoritative VPS sink", async () => {
  const routeUrl = pathToFileURL(
    path.resolve(import.meta.dirname, "../app/api/internal/operator-audit/route.ts"),
  ).href;
  const script = `
    const tokenHeader = "X-ParkourForge-Worker-Proxy-Token";
    const calls = [];
    globalThis.fetch = async (input, init) => {
      calls.push({
        url: String(input),
        method: String(init?.method || "GET"),
        token: new Headers(init?.headers).get(tokenHeader),
      });
      return Response.json({ ok: true, events: [{ id: "authoritative-audit", status: 400 }] });
    };
    const { NextRequest } = await import("next/server");
    const route = await import(${JSON.stringify(routeUrl)});
    const response = await route.GET(new NextRequest(
      "https://app.example/api/internal/operator-audit?limit=5",
      { headers: { [tokenHeader]: "test-worker-token" } },
    ));
    const payload = await response.json();
    if (response.status !== 200 || payload.events?.[0]?.id !== "authoritative-audit") {
      throw new Error("audit diagnostics did not return the VPS response");
    }
    if (calls.length !== 1 || calls[0].url !== "https://worker.example/api/internal/operator-audit?limit=5") {
      throw new Error("audit diagnostics did not target the authoritative VPS route");
    }
    if (calls[0].token !== "test-worker-token") {
      throw new Error("audit diagnostics omitted the internal worker token");
    }
  `;
  await execFileAsync(process.execPath, [
    "--conditions=react-server",
    "--import",
    "tsx",
    "--input-type=module",
    "--eval",
    script,
  ], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      NODE_ENV: "production",
      PRODUCTION_WORKER_BASE_URL: "https://worker.example",
      WORKER_PROXY_TOKEN: "test-worker-token",
    },
  });
});

test("audited VPS business writes fail closed while any durable deployment marker exists", async (t) => {
  const lockDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-write-gate-"));
  t.after(() => rm(lockDir, { recursive: true, force: true }));
  const originalLocalAudit = process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
  const originalLockDir = process.env.PARKOURFORGE_DEPLOY_LOCK_DIR;
  t.after(() => {
    if (originalLocalAudit === undefined) delete process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
    else process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = originalLocalAudit;
    if (originalLockDir === undefined) delete process.env.PARKOURFORGE_DEPLOY_LOCK_DIR;
    else process.env.PARKOURFORGE_DEPLOY_LOCK_DIR = originalLockDir;
  });
  process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = "1";
  process.env.PARKOURFORGE_DEPLOY_LOCK_DIR = lockDir;

  let calls = 0;
  const route = auditedOperatorRoute(async () => {
    calls += 1;
    return Response.json({ ok: true }, { status: 201 });
  });

  const allowed = await route(new Request("http://127.0.0.1/api/projects", { method: "POST" }));
  assert.equal(allowed.status, 201);
  assert.equal(calls, 1);

  for (const marker of ["write-gate", "transaction-active", "recovery-required", "activation-committed"]) {
    await writeFile(path.join(lockDir, marker), "active\n", "utf8");
    const response = await route(new Request("http://127.0.0.1/api/projects", { method: "POST" }));
    const payload = await response.json() as Record<string, unknown>;
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "30");
    assert.equal(payload.code, "VPS_DEPLOYMENT_WRITE_GATE");
    assert.equal(payload.marker, marker);
    assert.equal(calls, 1);
    await rm(path.join(lockDir, marker));
  }

  await rm(lockDir, { recursive: true, force: true });
  const unavailable = await route(
    new Request("http://127.0.0.1/api/projects", { method: "POST" }),
  );
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).marker, "state-unavailable");
  assert.equal(calls, 1);
});

test("deployment markers do not gate Vercel when the VPS local audit mode is disabled", async (t) => {
  const lockDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-vercel-write-gate-"));
  t.after(() => rm(lockDir, { recursive: true, force: true }));
  await mkdir(lockDir, { recursive: true });
  await writeFile(path.join(lockDir, "recovery-required"), "active\n", "utf8");
  const originalLocalAudit = process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
  const originalLockDir = process.env.PARKOURFORGE_DEPLOY_LOCK_DIR;
  t.after(() => {
    if (originalLocalAudit === undefined) delete process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
    else process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = originalLocalAudit;
    if (originalLockDir === undefined) delete process.env.PARKOURFORGE_DEPLOY_LOCK_DIR;
    else process.env.PARKOURFORGE_DEPLOY_LOCK_DIR = originalLockDir;
  });
  delete process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
  process.env.PARKOURFORGE_DEPLOY_LOCK_DIR = lockDir;

  const route = auditedOperatorRoute(() => new Response(null, { status: 204 }));
  const response = await route(new Request("https://example.test/api/projects", { method: "POST" }));
  assert.equal(response.status, 204);
});

test("deployment gate blocks legacy iPhone GET setup/claim before proxy or Drive side effects", async (t) => {
  const lockDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-iphone-get-gate-"));
  await writeFile(path.join(lockDir, "write-gate"), "active\n", "utf8");
  t.after(() => rm(lockDir, { recursive: true, force: true }));
  const originalLocalAudit = process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
  const originalLockDir = process.env.PARKOURFORGE_DEPLOY_LOCK_DIR;
  const originalFetch = globalThis.fetch;
  t.after(() => {
    if (originalLocalAudit === undefined) delete process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
    else process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = originalLocalAudit;
    if (originalLockDir === undefined) delete process.env.PARKOURFORGE_DEPLOY_LOCK_DIR;
    else process.env.PARKOURFORGE_DEPLOY_LOCK_DIR = originalLockDir;
    globalThis.fetch = originalFetch;
  });
  process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = "1";
  process.env.PARKOURFORGE_DEPLOY_LOCK_DIR = lockDir;
  let fetches = 0;
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error("must not proxy or call an external API");
  }) as typeof fetch;
  const iphone = await import("../app/api/publishing/iphone/route");

  for (const action of ["setup", "claim", "tasks"]) {
    const response = await iphone.GET(
      new Request(`http://127.0.0.1/api/publishing/iphone?action=${action}`) as never,
    );
    assert.equal(response.status, 503, action);
    assert.equal((await response.json()).code, "VPS_DEPLOYMENT_WRITE_GATE");
  }
  assert.equal(fetches, 0);
});

test("operator audit stays safe for proxy imports by avoiding a static node:fs import", async () => {
  for (const relative of ["../lib/operatorAuditRemote.ts", "../lib/deploymentWriteGate.ts"]) {
    const source = await readFile(path.resolve(import.meta.dirname, relative), "utf8");
    assert.doesNotMatch(source, /(?:import|export)[^;]*from\s+["']node:fs["']/);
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

test("every non-exempt mutating Route Handler uses the deployment-gated audit wrapper", async () => {
  const apiRoot = path.resolve(import.meta.dirname, "../app/api");
  const uncovered: string[] = [];
  for (const file of await routeFiles(apiRoot)) {
    const source = await readFile(file, "utf8");
    const methods = [...source.matchAll(
      /export\s+(?:(?:async\s+)?function|const)\s+(POST|PUT|PATCH|DELETE)\b/g,
    )].map((match) => match[1]!);
    if (methods.length === 0) continue;
    const relative = path.relative(apiRoot, file);
    if (relative === "internal/operator-audit/route.ts") continue;
    if (relative === "auth/login/route.ts" || relative === "auth/logout/route.ts") {
      if (!source.includes("standaloneOperator")) uncovered.push(relative);
      continue;
    }
    for (const method of methods) {
      const factoryWrapper = new RegExp(
        `export\\s+const\\s+${method}\\s*=\\s*auditedOperatorRoute\\(`,
      ).test(source);
      if (!factoryWrapper) uncovered.push(`${relative}:${method}`);
    }
  }
  assert.deepEqual(uncovered, []);
});

test("VPS runtime explicitly enables the local operator audit sink", async () => {
  const runtimeEnv = await readFile(
    path.resolve(import.meta.dirname, "../../../deploy/systemd/parkourforge-runtime.env"),
    "utf8",
  );
  assert.match(runtimeEnv, /^PARKOURFORGE_OPERATOR_AUDIT_LOCAL=1$/m);
});

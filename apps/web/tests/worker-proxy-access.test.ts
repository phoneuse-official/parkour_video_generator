import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  WORKER_PROXY_TOKEN_HEADER,
  internalWorkerProxyHeaders,
  isLoopbackHostname,
  isUnsignedWorkerDownloadPath,
  requireWorkerProxyAuthForLocalFallback,
  workerProxyAccessDecision,
} from "../lib/workerProxyAccess";

const ORIGINAL = {
  WORKER_PROXY_TOKEN: process.env.WORKER_PROXY_TOKEN,
  OPERATOR_AUTH_BYPASS_LOCAL: process.env.OPERATOR_AUTH_BYPASS_LOCAL,
  NODE_ENV: process.env.NODE_ENV,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function setEnv(name: string, value: string) {
  process.env[name] = value;
}

describe("worker proxy access control", () => {
  it("fails closed for encoded Worker download and artifact routes without matching signed Library routes", () => {
    for (const pathname of [
      "/api/worker/jobs/job-1/download",
      "/api/worker/jobs/download-bundle",
      "/api/worker/jobs/job-1/artifacts/plan.json",
      "/api/worker/jobs/job-1/artifacts/nested/frame.png",
      "/api/worker/jobs/job-1/%64ownload",
      "/api/worker/jobs/job-1/%2564ownload",
      "/api/worker/jobs/%64ownload-bundle",
      "/api/worker/jobs/%2564ownload-bundle",
      "/api/worker/jobs/%6aob-1/%61rtifacts/log.txt",
      "/api/worker/%6aobs/job-1/%64ownload",
      "/api/worker/jobs/job-1/%ZZdownload",
      "/api/worker/jobs/job-1/%E2%82download",
    ]) {
      assert.equal(isUnsignedWorkerDownloadPath(pathname), true, pathname);
    }
    for (const pathname of [
      "/api/worker/jobs/job-1",
      "/api/worker/jobs/job-1/artifacts",
      "/api/worker/jobs/job-1/fix-status",
      "/api/worker/jobs/job-1/download/extra",
      "/api/worker/jobs/job-1/download-status",
      "/api/library/file/remix/job-1",
      "/api/library/file/artifact/production%3Aone",
    ]) {
      assert.equal(isUnsignedWorkerDownloadPath(pathname), false, pathname);
    }
  });

  it("allows local read requests without the write header", () => {
    const decision = workerProxyAccessDecision({
      method: "GET",
      url: "http://127.0.0.1:3000/api/worker/bootstrap",
      headers: { host: "127.0.0.1:3000" },
    });

    assert.deepEqual(decision, { allowed: true });
  });

  it("allows local same-origin write requests with the proxy header", () => {
    const decision = workerProxyAccessDecision({
      method: "POST",
      url: "http://localhost:3000/api/worker/jobs",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "sec-fetch-site": "same-origin",
        [WORKER_PROXY_HEADER]: WORKER_PROXY_HEADER_VALUE,
      },
    });

    assert.deepEqual(decision, { allowed: true });
  });

  it("allows the request Host origin when Next normalizes request.url to localhost", () => {
    const decision = workerProxyAccessDecision({
      method: "POST",
      url: "http://localhost:3000/api/worker/jobs",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "sec-fetch-site": "same-origin",
        [WORKER_PROXY_HEADER]: WORKER_PROXY_HEADER_VALUE,
      },
    });

    assert.deepEqual(decision, { allowed: true });
  });

  it("blocks local write requests that do not come from the browser proxy helper", () => {
    const decision = workerProxyAccessDecision({
      method: "POST",
      url: "http://localhost:3000/api/worker/jobs",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "sec-fetch-site": "same-origin",
      },
    });

    assert.equal(decision.allowed, false);
    if (!decision.allowed) {
      assert.match(decision.reason, /proxy header/i);
    }
  });

  it("blocks cross-origin attempts even when they target localhost", () => {
    const decision = workerProxyAccessDecision({
      method: "POST",
      url: "http://127.0.0.1:3000/api/worker/jobs",
      headers: {
        host: "127.0.0.1:3000",
        origin: "https://attacker.example",
        [WORKER_PROXY_HEADER]: WORKER_PROXY_HEADER_VALUE,
      },
    });

    assert.equal(decision.allowed, false);
    if (!decision.allowed) {
      assert.match(decision.reason, /cross-origin/i);
    }
  });

  it("does not treat a remote or loopback Host as an authentication signal", () => {
    const decision = workerProxyAccessDecision({
      method: "GET",
      url: "https://parkourforge.example/api/worker/bootstrap",
      headers: { host: "parkourforge.example" },
    });

    assert.deepEqual(decision, { allowed: true });
  });

  it("does not use a download path as a special Host-based trust signal", () => {
    const decision = workerProxyAccessDecision({
      method: "GET",
      url: "https://parkourforge.example/api/worker/jobs/job-1/download",
      headers: {
        host: "localhost",
        origin: "https://attacker.example",
        "sec-fetch-site": "cross-site",
      },
    });

    assert.deepEqual(decision, { allowed: true });
  });

  it("treats localhost, IPv4 loopback, and IPv6 loopback as local boundaries", () => {
    assert.equal(isLoopbackHostname("localhost:3000"), true);
    assert.equal(isLoopbackHostname("127.9.8.7:3000"), true);
    assert.equal(isLoopbackHostname("[::1]:3000"), true);
    assert.equal(isLoopbackHostname("192.168.1.20:3000"), false);
  });

  it("requires the shared token at the receiver in production even for loopback URLs", () => {
    setEnv("NODE_ENV", "production");
    process.env.OPERATOR_AUTH_BYPASS_LOCAL = "1";
    process.env.WORKER_PROXY_TOKEN = "internal-secret";

    const forgedLocal = requireWorkerProxyAuthForLocalFallback(new Request("http://localhost/api/jobs"));
    assert.equal(forgedLocal?.status, 403);

    const authenticated = requireWorkerProxyAuthForLocalFallback(new Request("https://worker.example/api/jobs", {
      headers: { [WORKER_PROXY_TOKEN_HEADER]: "internal-secret" },
    }));
    assert.equal(authenticated, null);
    restoreEnv();
  });

  it("fails closed in production when the shared token is not configured", async () => {
    setEnv("NODE_ENV", "production");
    delete process.env.WORKER_PROXY_TOKEN;
    const response = requireWorkerProxyAuthForLocalFallback(new Request("http://127.0.0.1/api/jobs"));
    assert.equal(response?.status, 503);
    assert.match(await response!.text(), /not configured/i);
    restoreEnv();
  });

  it("keeps the explicit non-production localhost escape hatch for development", () => {
    setEnv("NODE_ENV", "development");
    process.env.OPERATOR_AUTH_BYPASS_LOCAL = "1";
    delete process.env.WORKER_PROXY_TOKEN;
    assert.equal(
      requireWorkerProxyAuthForLocalFallback(new Request("http://127.0.0.1/api/jobs")),
      null,
    );
    restoreEnv();
  });

  it("builds internal client headers from the shared token", () => {
    process.env.WORKER_PROXY_TOKEN = "internal-secret";
    const headers = internalWorkerProxyHeaders({ "Content-Type": "application/json" });
    assert.equal(headers.get(WORKER_PROXY_TOKEN_HEADER), "internal-secret");
    assert.equal(headers.get(WORKER_PROXY_HEADER), WORKER_PROXY_HEADER_VALUE);
    restoreEnv();
  });
});

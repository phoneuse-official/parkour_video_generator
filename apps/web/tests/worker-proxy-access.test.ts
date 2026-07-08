import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  isLoopbackHostname,
  workerProxyAccessDecision,
} from "../lib/workerProxyAccess";

describe("worker proxy access control", () => {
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

  it("blocks remote host access to the worker proxy", () => {
    const decision = workerProxyAccessDecision({
      method: "GET",
      url: "https://parkourforge.example/api/worker/bootstrap",
      headers: { host: "parkourforge.example" },
    });

    assert.equal(decision.allowed, false);
    if (!decision.allowed) {
      assert.match(decision.reason, /local host/i);
    }
  });

  it("allows direct exclusive client batch downloads from the render host", () => {
    const decision = workerProxyAccessDecision({
      method: "GET",
      url: "https://parkourforge.example/api/clients/cluely/renders/download?runId=cluely-20260708T120000-demo",
      headers: { host: "parkourforge.example" },
    });

    assert.deepEqual(decision, { allowed: true });
  });

  it("treats localhost, IPv4 loopback, and IPv6 loopback as local boundaries", () => {
    assert.equal(isLoopbackHostname("localhost:3000"), true);
    assert.equal(isLoopbackHostname("127.9.8.7:3000"), true);
    assert.equal(isLoopbackHostname("[::1]:3000"), true);
    assert.equal(isLoopbackHostname("192.168.1.20:3000"), false);
  });
});

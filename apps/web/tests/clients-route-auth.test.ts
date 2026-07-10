import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { GET } from "../app/api/clients/route";
import { WORKER_PROXY_TOKEN_HEADER } from "../lib/workerProxyAccess";

const ORIGINAL = {
  NODE_ENV: process.env.NODE_ENV,
  WORKER_PROXY_TOKEN: process.env.WORKER_PROXY_TOKEN,
  OPERATOR_AUTH_BYPASS_LOCAL: process.env.OPERATOR_AUTH_BYPASS_LOCAL,
};

function restoreEnvironment() {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function setEnv(name: string, value: string) {
  process.env[name] = value;
}

describe("client inventory route authentication", () => {
  afterEach(restoreEnvironment);

  it("rejects a production loopback request without the internal token", async () => {
    setEnv("NODE_ENV", "production");
    setEnv("OPERATOR_AUTH_BYPASS_LOCAL", "1");
    setEnv("WORKER_PROXY_TOKEN", "internal-secret");

    const response = await GET(new Request("http://localhost/api/clients"));

    assert.equal(response.status, 403);
  });

  it("serves the inventory after the proxy injects the internal token", async () => {
    setEnv("NODE_ENV", "production");
    setEnv("WORKER_PROXY_TOKEN", "internal-secret");

    const response = await GET(new Request("https://worker.example/api/clients", {
      headers: { [WORKER_PROXY_TOKEN_HEADER]: "internal-secret" },
    }));
    const payload = await response.json() as { ok?: boolean; clients?: Array<{ id: string }> };

    assert.equal(response.status, 200);
    assert.equal(payload.ok, true);
    assert.ok(payload.clients?.some((client) => client.id === "dapital"));
  });
});

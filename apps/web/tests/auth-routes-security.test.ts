import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

import { POST as login } from "../app/api/auth/login/route";
import { POST as logout } from "../app/api/auth/logout/route";
import { GET as sessionStatus } from "../app/api/auth/session/route";
import { resetOperatorLoginRateLimitForTests } from "../lib/operatorAuth";

const ORIGINAL = {
  OPERATOR_AUTH_SECRET: process.env.OPERATOR_AUTH_SECRET,
  OPERATOR_EMAIL: process.env.OPERATOR_EMAIL,
  OPERATOR_NAME: process.env.OPERATOR_NAME,
  OPERATOR_PASSWORD: process.env.OPERATOR_PASSWORD,
  OPERATOR_PASSWORD_HASH: process.env.OPERATOR_PASSWORD_HASH,
  OPERATOR_AUTH_DISABLED: process.env.OPERATOR_AUTH_DISABLED,
  PRODUCTION_WORKER_BASE_URL: process.env.PRODUCTION_WORKER_BASE_URL,
  WORKER_PROXY_TOKEN: process.env.WORKER_PROXY_TOKEN,
};

beforeEach(() => {
  process.env.OPERATOR_AUTH_SECRET = "s".repeat(48);
  process.env.OPERATOR_EMAIL = "operator@example.com";
  process.env.OPERATOR_NAME = "Operator";
  process.env.OPERATOR_PASSWORD = "correct-password";
  delete process.env.OPERATOR_PASSWORD_HASH;
  delete process.env.OPERATOR_AUTH_DISABLED;
  delete process.env.PRODUCTION_WORKER_BASE_URL;
  delete process.env.WORKER_PROXY_TOKEN;
  resetOperatorLoginRateLimitForTests();
});

afterEach(() => {
  resetOperatorLoginRateLimitForTests();
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function loginRequest(password: string, headers: HeadersInit = {}) {
  return new NextRequest("https://parkourforge.example/api/auth/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://parkourforge.example",
      "sec-fetch-site": "same-origin",
      "x-real-ip": "203.0.113.10",
      ...Object.fromEntries(new Headers(headers)),
    },
    body: JSON.stringify({ email: "operator@example.com", password }),
  });
}

describe("authentication Route Handler security", () => {
  it("hides the sign-out control while open access is active", async () => {
    const source = await readFile(
      path.resolve(import.meta.dirname, "../components/layout/sidebar.tsx"),
      "utf8",
    );
    assert.match(source, /fetch\("\/api\/auth\/session"/);
    assert.match(source, /authenticationRequired && \(/);
  });

  it("blocks cross-origin login and logout even when Next proxy is bypassed", async () => {
    const headers = {
      origin: "https://attacker.example",
      "sec-fetch-site": "cross-site",
    };
    const loginResponse = await login(new NextRequest(
      "https://localhost/api/auth/login",
      { method: "POST", headers, body: "{}" },
    ));
    const logoutResponse = await logout(new NextRequest(
      "https://localhost/api/auth/logout",
      { method: "POST", headers },
    ));
    assert.equal(loginResponse.status, 403);
    assert.equal(logoutResponse.status, 403);
  });

  it("provides reversible open access without a password or session cookie", async () => {
    process.env.OPERATOR_AUTH_DISABLED = "1";
    delete process.env.OPERATOR_AUTH_SECRET;
    delete process.env.OPERATOR_EMAIL;
    delete process.env.OPERATOR_PASSWORD;

    const response = await login(loginRequest("unused"));
    const payload = await response.json() as {
      authenticationRequired?: boolean;
      operator?: { email?: string };
    };
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(payload.authenticationRequired, false);
    assert.equal(payload.operator?.email, "open-access@parkourforge.local");

    const statusResponse = await sessionStatus(new NextRequest(
      "https://parkourforge.example/api/auth/session",
    ));
    const status = await statusResponse.json() as {
      authenticationRequired?: boolean;
      operator?: { email?: string; expiresAt?: number | null };
    };
    assert.equal(status.authenticationRequired, false);
    assert.equal(status.operator?.email, "open-access@parkourforge.local");
    assert.equal(status.operator?.expiresAt, null);

    const crossOrigin = await login(new NextRequest(
      "https://parkourforge.example/api/auth/login",
      {
        method: "POST",
        headers: {
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
        body: "{}",
      },
    ));
    assert.equal(crossOrigin.status, 403);
  });

  it("locks repeated credential failures with Retry-After", async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const response = await login(loginRequest("wrong-password"));
      assert.equal(response.status, 401, `attempt ${attempt}`);
    }
    const threshold = await login(loginRequest("wrong-password"));
    assert.equal(threshold.status, 429);
    assert.ok(Number(threshold.headers.get("retry-after")) > 0);

    const blockedCorrectPassword = await login(loginRequest("correct-password"));
    assert.equal(blockedCorrectPassword.status, 429);
  });

  it("clears prior failures after a successful login", async () => {
    assert.equal((await login(loginRequest("wrong-password"))).status, 401);
    const success = await login(loginRequest("correct-password"));
    assert.equal(success.status, 200);
    assert.match(success.headers.get("set-cookie") ?? "", /parkourforge_operator=/);
  });

  it("records completed login and logout events with the verified operator", async () => {
    const originalFetch = globalThis.fetch;
    const posted: Array<Record<string, unknown>> = [];
    process.env.PRODUCTION_WORKER_BASE_URL = "https://worker.example";
    process.env.WORKER_PROXY_TOKEN = "test-worker-token";
    globalThis.fetch = async (_input, init) => {
      posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(null, { status: 200 });
    };
    try {
      const loginResponse = await login(loginRequest("correct-password"));
      const cookie = (loginResponse.headers.get("set-cookie") ?? "").split(";", 1)[0];
      const logoutResponse = await logout(new NextRequest(
        "https://parkourforge.example/api/auth/logout",
        {
          method: "POST",
          headers: {
            cookie,
            origin: "https://parkourforge.example",
            "sec-fetch-site": "same-origin",
          },
        },
      ));

      assert.equal(loginResponse.status, 200);
      assert.equal(logoutResponse.status, 200);
      assert.equal(posted.length, 2);
      assert.deepEqual(posted.map((event) => event.status), [200, 200]);
      assert.deepEqual(
        posted.map((event) => event.operator),
        ["operator@example.com", "operator@example.com"],
      );
      assert.notEqual(posted[0]?.id, posted[1]?.id);
      assert.ok(posted.every((event) => typeof event.completedAt === "string"));
      assert.ok(posted.every((event) => typeof event.durationMs === "number"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

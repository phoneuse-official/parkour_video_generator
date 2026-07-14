import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";

import { OPERATOR_EMAIL_HEADER } from "../lib/operatorAuth";
import { signedDownloadQuery } from "../lib/signedDownload";
import { WORKER_PROXY_TOKEN_HEADER } from "../lib/workerProxyAccess";
import { config, proxy } from "../proxy";

const ORIGINAL = {
  NODE_ENV: process.env.NODE_ENV,
  OPERATOR_AUTH_BYPASS_LOCAL: process.env.OPERATOR_AUTH_BYPASS_LOCAL,
  OPERATOR_AUTH_SECRET: process.env.OPERATOR_AUTH_SECRET,
  OPERATOR_EMAIL: process.env.OPERATOR_EMAIL,
  OPERATOR_PASSWORD: process.env.OPERATOR_PASSWORD,
  OPERATOR_PASSWORD_HASH: process.env.OPERATOR_PASSWORD_HASH,
  OPERATOR_AUTH_DISABLED: process.env.OPERATOR_AUTH_DISABLED,
  ARTIFACT_DOWNLOAD_SECRET: process.env.ARTIFACT_DOWNLOAD_SECRET,
  PRODUCTION_WORKER_BASE_URL: process.env.PRODUCTION_WORKER_BASE_URL,
  WORKER_PROXY_TOKEN: process.env.WORKER_PROXY_TOKEN,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const event = { waitUntil() {} } as never;

function setEnv(name: string, value: string) {
  process.env[name] = value;
}

describe("Next proxy security boundary", () => {
  it("matches API static assets so the Fix Editor receives session-derived auth", () => {
    for (const pathname of [
      "/api/worker/static/fix.js",
      "/api/worker/static/fix.css",
      "/api/worker/static/icon.png",
    ]) {
      assert.equal(unstable_doesMiddlewareMatch({ config, url: pathname }), true, pathname);
    }
    assert.equal(unstable_doesMiddlewareMatch({ config, url: "/public/app.js" }), false);
  });

  it("always matches generated history MP4 paths before the private route boundary", () => {
    assert.equal(
      unstable_doesMiddlewareMatch({
        config,
        url: "/generated/history/remix-artifacts/abc123.mp4",
      }),
      true,
    );
  });

  it("blocks cross-origin login and logout before the public-path bypass", async () => {
    for (const pathname of ["/api/auth/login", "/api/auth/logout"]) {
      const response = await proxy(new NextRequest(`https://parkourforge.example${pathname}`, {
        method: "POST",
        headers: {
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
      }), event);
      assert.equal(response.status, 403);
    }
  });

  it("does not honor a localhost auth bypass in production", async () => {
    setEnv("NODE_ENV", "production");
    process.env.OPERATOR_AUTH_BYPASS_LOCAL = "1";
    process.env.OPERATOR_AUTH_SECRET = "s".repeat(48);
    process.env.OPERATOR_EMAIL = "operator@example.com";
    process.env.OPERATOR_PASSWORD = "test-password";

    const response = await proxy(new NextRequest("http://localhost/api/clients"), event);
    assert.equal(response.status, 401);
  });

  it("accepts a valid internal token without relying on Host", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "internal-secret";
    const response = await proxy(new NextRequest("https://forged.example/api/clients", {
      headers: { "X-ParkourForge-Worker-Proxy-Token": "internal-secret" },
    }), event);
    assert.equal(response.status, 200);
  });

  it("supports explicit open access while preserving write and service-token boundaries", async () => {
    setEnv("NODE_ENV", "production");
    process.env.OPERATOR_AUTH_DISABLED = "1";
    process.env.WORKER_PROXY_TOKEN = "internal-secret";
    delete process.env.OPERATOR_AUTH_SECRET;
    delete process.env.OPERATOR_EMAIL;
    delete process.env.OPERATOR_PASSWORD;
    delete process.env.OPERATOR_PASSWORD_HASH;
    delete process.env.PRODUCTION_WORKER_BASE_URL;

    const page = await proxy(new NextRequest("https://parkourforge.example/command-center"), event);
    assert.equal(page.status, 200);
    assert.equal(
      page.headers.get(`x-middleware-request-${WORKER_PROXY_TOKEN_HEADER.toLowerCase()}`),
      "internal-secret",
    );
    assert.equal(
      page.headers.get(`x-middleware-request-${OPERATOR_EMAIL_HEADER.toLowerCase()}`),
      "open-access@parkourforge.local",
    );

    const loginPage = await proxy(new NextRequest("https://parkourforge.example/login"), event);
    assert.equal(loginPage.status, 307);
    assert.equal(new URL(loginPage.headers.get("location")!).pathname, "/command-center");

    const crossOriginWrite = await proxy(new NextRequest("https://parkourforge.example/api/clients", {
      method: "POST",
      headers: {
        origin: "https://attacker.example",
        "sec-fetch-site": "cross-site",
      },
    }), event);
    assert.equal(crossOriginWrite.status, 403);

    // Open-access mode must never hand the internal worker token to anonymous
    // callers. A same-origin mutating API request WITHOUT the token is rejected
    // outright when the token is configured (VPS behind the Vercel proxy hop).
    const sameOriginWrite = await proxy(new NextRequest("https://parkourforge.example/api/clients", {
      method: "POST",
      headers: {
        origin: "https://parkourforge.example",
        "sec-fetch-site": "same-origin",
      },
    }), event);
    assert.equal(sameOriginWrite.status, 401);

    // The legitimate machine caller (Vercel hop / batch runner / production
    // worker) carries the token and is admitted as the internal worker.
    const tokenedWrite = await proxy(new NextRequest("https://parkourforge.example/api/clients", {
      method: "POST",
      headers: {
        origin: "https://parkourforge.example",
        "sec-fetch-site": "same-origin",
        [WORKER_PROXY_TOKEN_HEADER]: "internal-secret",
      },
    }), event);
    assert.equal(tokenedWrite.status, 200);

    // A non-mutating open-access read still passes and gets the operator
    // identity injected (reads stay open; only writes require the token).
    const openAccessRead = await proxy(new NextRequest("https://parkourforge.example/api/clients", {
      headers: { origin: "https://parkourforge.example", "sec-fetch-site": "same-origin" },
    }), event);
    assert.equal(openAccessRead.status, 200);
    assert.equal(
      openAccessRead.headers.get(`x-middleware-request-${WORKER_PROXY_TOKEN_HEADER.toLowerCase()}`),
      "internal-secret",
    );

    const unsignedDownload = await proxy(new NextRequest(
      "https://parkourforge.example/api/worker/jobs/job-1/download",
    ), event);
    assert.equal(unsignedDownload.status, 403);

    const trustedDownload = await proxy(new NextRequest(
      "https://parkourforge.example/api/worker/jobs/job-1/download",
      { headers: { [WORKER_PROXY_TOKEN_HEADER]: "internal-secret" } },
    ), event);
    assert.equal(trustedDownload.status, 200);
  });

  it("blocks old unsigned worker download URLs before operator authentication", async () => {
    setEnv("NODE_ENV", "production");
    process.env.WORKER_PROXY_TOKEN = "internal-secret";
    process.env.OPERATOR_AUTH_SECRET = "s".repeat(48);
    process.env.OPERATOR_EMAIL = "operator@example.com";
    process.env.OPERATOR_PASSWORD = "test-password";
    const response = await proxy(new NextRequest(
      "https://parkourforge.example/api/worker/jobs/job-1/download",
    ), event);
    assert.equal(response.status, 403);
  });

  it("normalizes encoded Worker file paths while preserving trusted internal and signed Library access", async () => {
    setEnv("NODE_ENV", "production");
    process.env.OPERATOR_AUTH_DISABLED = "1";
    process.env.WORKER_PROXY_TOKEN = "internal-secret";
    process.env.ARTIFACT_DOWNLOAD_SECRET = "download-secret-that-is-long-enough-for-hmac";

    for (const pathname of [
      "/api/worker/jobs/job-1/%64ownload",
      "/api/worker/jobs/job-1/%2564ownload",
      "/api/worker/jobs/%64ownload-bundle?jobIds=job-1",
      "/api/worker/jobs/%2564ownload-bundle?jobIds=job-1",
      "/api/worker/jobs/job-1/%ZZdownload",
      "/api/worker/jobs/job-1/artifacts/plan.json",
      "/api/worker/jobs/job-1/%61rtifacts/nested%2Fframe.png",
    ]) {
      const response = await proxy(new NextRequest(`https://parkourforge.example${pathname}`), event);
      assert.equal(response.status, 403, pathname);
    }

    const trustedArtifact = await proxy(new NextRequest(
      "https://parkourforge.example/api/worker/jobs/job-1/artifacts/plan.json",
      { headers: { [WORKER_PROXY_TOKEN_HEADER]: "internal-secret" } },
    ), event);
    assert.equal(trustedArtifact.status, 200);

    const signedPath = "/api/library/file/artifact/production%3Aone";
    const signedQuery = await signedDownloadQuery(signedPath, 120);
    const signedLibrary = await proxy(new NextRequest(
      `https://parkourforge.example${signedPath}?expires=${signedQuery.expires}&sig=${signedQuery.sig}`,
    ), event);
    assert.equal(signedLibrary.status, 200);
  });

  it("adds browser security headers to public and protected responses", async () => {
    const response = await proxy(new NextRequest("https://parkourforge.example/login"), event);
    const csp = response.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "same-origin");
  });
});

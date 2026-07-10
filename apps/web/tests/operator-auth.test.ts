import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { afterEach, describe, it } from "node:test";

import {
  createOperatorSession,
  isLocalAuthBypassAllowed,
  isOperatorAuthDisabled,
  isSameOriginWriteAllowed,
  openAccessOperatorIdentity,
  operatorAuthConfig,
  readCookie,
  verifyOperatorCredentials,
  verifyOperatorSession,
} from "../lib/operatorAuth";

const ORIGINAL = {
  OPERATOR_AUTH_SECRET: process.env.OPERATOR_AUTH_SECRET,
  OPERATOR_EMAIL: process.env.OPERATOR_EMAIL,
  OPERATOR_NAME: process.env.OPERATOR_NAME,
  OPERATOR_PASSWORD: process.env.OPERATOR_PASSWORD,
  OPERATOR_PASSWORD_HASH: process.env.OPERATOR_PASSWORD_HASH,
  OPERATOR_AUTH_DISABLED: process.env.OPERATOR_AUTH_DISABLED,
  OPERATOR_AUTH_BYPASS_LOCAL: process.env.OPERATOR_AUTH_BYPASS_LOCAL,
  OPERATOR_ALLOWED_ORIGINS: process.env.OPERATOR_ALLOWED_ORIGINS,
  NODE_ENV: process.env.NODE_ENV,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function configure(password = "correct horse battery staple") {
  const salt = Buffer.from("operator-test-salt");
  const digest = pbkdf2Sync(password, salt, 100_000, 32, "sha256");
  process.env.OPERATOR_AUTH_SECRET = "s".repeat(48);
  process.env.OPERATOR_EMAIL = "operator@example.com";
  process.env.OPERATOR_NAME = "Release Operator";
  delete process.env.OPERATOR_PASSWORD;
  process.env.OPERATOR_PASSWORD_HASH = `pbkdf2-sha256$100000$${salt.toString("base64url")}$${digest.toString("base64url")}`;
}

function setEnv(name: string, value: string) {
  process.env[name] = value;
}

describe("operator authentication", () => {
  it("fails closed when required configuration is missing", () => {
    delete process.env.OPERATOR_AUTH_SECRET;
    delete process.env.OPERATOR_EMAIL;
    delete process.env.OPERATOR_PASSWORD;
    delete process.env.OPERATOR_PASSWORD_HASH;
    assert.equal(operatorAuthConfig().configured, false);
  });

  it("only disables interactive authentication for the exact explicit flag", () => {
    delete process.env.OPERATOR_AUTH_DISABLED;
    assert.equal(isOperatorAuthDisabled(), false);
    process.env.OPERATOR_AUTH_DISABLED = "true";
    assert.equal(isOperatorAuthDisabled(), false);
    process.env.OPERATOR_AUTH_DISABLED = "1";
    assert.equal(isOperatorAuthDisabled(), true);
    assert.deepEqual(openAccessOperatorIdentity(), {
      email: "open-access@parkourforge.local",
      name: "Open Access",
    });
  });

  it("verifies the password hash and rejects the wrong password", async () => {
    configure();
    assert.equal(await verifyOperatorCredentials("operator@example.com", "correct horse battery staple"), true);
    assert.equal(await verifyOperatorCredentials("operator@example.com", "wrong"), false);
    assert.equal(await verifyOperatorCredentials("other@example.com", "correct horse battery staple"), false);
  });

  it("signs, validates, and detects tampering in operator sessions", async () => {
    configure();
    const token = await createOperatorSession();
    const session = await verifyOperatorSession(token);
    assert.equal(session?.email, "operator@example.com");
    assert.equal(session?.name, "Release Operator");
    assert.equal(await verifyOperatorSession(`${token}x`), null);
  });

  it("reads an exact cookie name", () => {
    assert.equal(readCookie("a=1; parkourforge_operator=abc.def; b=2", "parkourforge_operator"), "abc.def");
    assert.equal(readCookie("parkourforge_operator_extra=no", "parkourforge_operator"), null);
  });

  it("only permits the localhost auth bypass when explicitly enabled outside production", () => {
    process.env.OPERATOR_AUTH_BYPASS_LOCAL = "1";
    setEnv("NODE_ENV", "development");
    assert.equal(isLocalAuthBypassAllowed("localhost"), true);
    assert.equal(isLocalAuthBypassAllowed("127.0.0.1"), true);
    assert.equal(isLocalAuthBypassAllowed("parkourforge.example"), false);

    setEnv("NODE_ENV", "production");
    assert.equal(isLocalAuthBypassAllowed("localhost"), false);

    setEnv("NODE_ENV", "development");
    delete process.env.OPERATOR_AUTH_BYPASS_LOCAL;
    assert.equal(isLocalAuthBypassAllowed("localhost"), false);
  });

  it("uses Fetch Metadata or configured origins instead of trusting Host for writes", () => {
    setEnv("NODE_ENV", "production");
    process.env.OPERATOR_ALLOWED_ORIGINS = "https://parkourforge.example";

    assert.equal(isSameOriginWriteAllowed({
      method: "POST",
      url: "https://forged-host.example/api/auth/login",
      headers: new Headers({
        origin: "https://parkourforge.example",
        "sec-fetch-site": "same-origin",
      }),
    }), true);
    assert.equal(isSameOriginWriteAllowed({
      method: "POST",
      url: "https://localhost/api/auth/logout",
      headers: new Headers({
        origin: "https://attacker.example",
        "sec-fetch-site": "cross-site",
      }),
    }), false);
    assert.equal(isSameOriginWriteAllowed({
      method: "POST",
      url: "https://localhost/api/auth/logout",
      headers: new Headers({ origin: "https://attacker.example" }),
    }), false);
    assert.equal(isSameOriginWriteAllowed({
      method: "POST",
      url: "https://localhost/api/auth/logout",
      headers: new Headers({ origin: "https://parkourforge.example" }),
    }), true);
    assert.equal(isSameOriginWriteAllowed({
      method: "POST",
      url: "https://localhost/api/internal/task",
      headers: new Headers(),
    }), true);
  });
});

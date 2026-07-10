import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { afterEach, describe, it } from "node:test";

import {
  createOperatorSession,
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

describe("operator authentication", () => {
  it("fails closed when required configuration is missing", () => {
    delete process.env.OPERATOR_AUTH_SECRET;
    delete process.env.OPERATOR_EMAIL;
    delete process.env.OPERATOR_PASSWORD;
    delete process.env.OPERATOR_PASSWORD_HASH;
    assert.equal(operatorAuthConfig().configured, false);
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
});

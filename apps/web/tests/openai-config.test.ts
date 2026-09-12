import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveOpenAIApiKeys, resolveOpenAIRuntimeRoot } from "../lib/_node/openaiConfig";

describe("OpenAI credential selection", () => {
  it("keeps a stale rotation pool from overriding the primary key", () => {
    assert.deepEqual(resolveOpenAIApiKeys({
      OPENAI_API_KEY: "fresh-primary",
      OPENAI_API_KEYS: "stale-one, stale-two",
    }), ["fresh-primary"]);
  });

  it("uses a pool only when explicitly enabled or when no primary exists", () => {
    assert.deepEqual(resolveOpenAIApiKeys({
      OPENAI_API_KEY: "primary",
      OPENAI_API_KEYS: "pool-one,pool-two",
      OPENAI_KEY_ROTATION_ENABLED: "true",
    }), ["pool-one", "pool-two"]);
    assert.deepEqual(resolveOpenAIApiKeys({
      OPENAI_API_KEYS: "pool-one,pool-two",
    }), ["pool-one", "pool-two"]);
  });

  it("uses writable temporary storage for the usage ledger on Vercel", () => {
    assert.equal(resolveOpenAIRuntimeRoot(
      { VERCEL: "1" },
      { homeDir: "/home/unwritable", tmpDir: "/tmp" },
    ), "/tmp/parkourforge");
    assert.equal(resolveOpenAIRuntimeRoot(
      { VERCEL: "1", GENERATED_DIR: "/data/explicit" },
      { homeDir: "/home/unwritable", tmpDir: "/tmp" },
    ), "/data/explicit");
  });
});

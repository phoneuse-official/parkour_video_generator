import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveOpenAIApiKeys } from "../lib/_node/openaiConfig";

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
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isOpenAICredentialFailure } from "../lib/_node/openaiClient";

describe("OpenAI provider credential circuit", () => {
  it("trips on direct invalid-token responses and relay invalid-token cooldowns", () => {
    assert.equal(isOpenAICredentialFailure(401, '{"message":"Invalid token"}'), true);
    assert.equal(
      isOpenAICredentialFailure(429, "You have used invalid tokens multiple times, wait 120s"),
      true,
    );
  });

  it("does not turn normal saturation into a credential outage", () => {
    assert.equal(isOpenAICredentialFailure(429, "upstream load saturated; try again later"), false);
  });
});

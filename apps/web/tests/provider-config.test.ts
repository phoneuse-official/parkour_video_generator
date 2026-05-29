import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveOpenAIBaseUrl } from "../lib/_node/openaiConfig";
import { hasProviderKey } from "../lib/providers/config";

describe("provider config", () => {
  it("uses OPENAI_BASE_URL for OpenAI-compatible gateways", () => {
    assert.equal(
      resolveOpenAIBaseUrl({ OPENAI_BASE_URL: "https://vectorengine.ai/v1/" }),
      "https://vectorengine.ai/v1",
    );
  });

  it("falls back to the official OpenAI API base", () => {
    assert.equal(resolveOpenAIBaseUrl({}), "https://api.openai.com/v1");
  });

  it("recognizes the repo's Apify API token variable", () => {
    assert.equal(
      hasProviderKey(["APIFY_API_TOKEN", "APIFY_TOKEN"], {
        APIFY_API_TOKEN: "present",
      }),
      true,
    );
  });
});

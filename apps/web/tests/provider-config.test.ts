import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveAnthropicMessagesUrl } from "../lib/_node/anthropicClient";
import { resolveOpenAIBaseUrl } from "../lib/_node/openaiConfig";
import { resolveXaiBaseUrl } from "../lib/_node/xaiClient";
import { hasProviderKey } from "../lib/providers/config";

describe("provider config", () => {
  it("uses OPENAI_BASE_URL for OpenAI-compatible gateways", () => {
    assert.equal(
      resolveOpenAIBaseUrl({ OPENAI_BASE_URL: "https://vectorengine.ai/v1/" }),
      "https://vectorengine.ai/v1",
    );
  });

  it("falls back to Vector Engine base URL aliases for OpenAI-compatible gateways", () => {
    assert.equal(
      resolveOpenAIBaseUrl({ VECTORENGINE_BASE_URL: "https://vectorengine.ai/v1/" }),
      "https://vectorengine.ai/v1",
    );
    assert.equal(
      resolveOpenAIBaseUrl({ VECTOR_ENGINE_BASE_URL: "https://vectorengine.ai/v1/" }),
      "https://vectorengine.ai/v1",
    );
  });

  it("falls back to the official OpenAI API base", () => {
    assert.equal(resolveOpenAIBaseUrl({}), "https://api.openai.com/v1");
  });

  it("uses ANTHROPIC_BASE_URL for Anthropic-compatible gateways", () => {
    assert.equal(
      resolveAnthropicMessagesUrl({ ANTHROPIC_BASE_URL: "https://vectorengine.ai/v1/" }),
      "https://vectorengine.ai/v1/messages",
    );
    assert.equal(
      resolveAnthropicMessagesUrl({ ANTHROPIC_BASE_URL: "https://vectorengine.ai/v1/messages" }),
      "https://vectorengine.ai/v1/messages",
    );
  });

  it("uses gateway base URLs for xAI-compatible fallbacks", () => {
    assert.equal(
      resolveXaiBaseUrl({ XAI_BASE_URL: "https://vectorengine.ai/v1/" }),
      "https://vectorengine.ai/v1",
    );
    assert.equal(
      resolveXaiBaseUrl({ OPENAI_BASE_URL: "https://vectorengine.ai/v1/" }),
      "https://vectorengine.ai/v1",
    );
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

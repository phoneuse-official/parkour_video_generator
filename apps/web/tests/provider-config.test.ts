import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  anthropicStructuredOutputTransportSchema,
  assertAnthropicStructuredOutputTransportSchema,
  assertClaudeStructuredStopReason,
  claudeStructuredOutput,
  claudeText,
  parseClaudeStructuredOutput,
  resolveAnthropicMessagesUrl,
} from "../lib/_node/anthropicClient";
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

  it("parses Anthropic JSON-schema output and rejects non-object roots", () => {
    assert.deepEqual(
      parseClaudeStructuredOutput<{ ok: boolean }>(' {"ok": true} ', "probe"),
      { ok: true },
    );
    assert.deepEqual(
      parseClaudeStructuredOutput<{ ok: boolean }>('```json\n{"ok":true}\n```', "probe"),
      { ok: true },
    );
    assert.throws(
      () => parseClaudeStructuredOutput("[]", "probe"),
      /JSON root must be an object/,
    );
    assert.throws(
      () => parseClaudeStructuredOutput("not json", "probe"),
      /non-JSON text/,
    );
    assert.throws(
      () => parseClaudeStructuredOutput('Here is JSON:\n{"ok":true}', "probe"),
      /Anthropic structured output for probe was not valid JSON/,
    );
  });

  it("fails closed on Anthropic structured-output refusal and truncation", () => {
    assert.doesNotThrow(() => assertClaudeStructuredStopReason("end_turn", "probe"));
    assert.doesNotThrow(() => assertClaudeStructuredStopReason(null, "probe"));
    assert.throws(
      () => assertClaudeStructuredStopReason("refusal", "probe"),
      /stopped with refusal/,
    );
    assert.throws(
      () => assertClaudeStructuredStopReason("max_tokens", "probe"),
      /reached max_tokens/,
    );
    assert.throws(
      () => assertClaudeStructuredStopReason("pause_turn", "probe"),
      /unsupported reason pause_turn/,
    );
  });

  it("projects validation-only constraints out of the Anthropic wire schema without mutating the original", () => {
    const schema = {
      type: "object",
      properties: {
        maxItems: { type: "string", default: "property name stays intact" },
        pattern: { type: "boolean" },
        format: { type: "number" },
        scripts: {
          type: "array",
          minItems: 3,
          maxItems: 3,
          description: "exactly 3 scripts",
          items: {
            type: "object",
            properties: {
              lines: {
                type: "array",
                minItems: 12,
                maxItems: 12,
                items: {
                  type: "string",
                  minLength: 4,
                  maxLength: 180,
                  pattern: "^(Peter|Stewie): .{1,180}$",
                },
              },
            },
            required: ["lines"],
            additionalProperties: false,
          },
        },
      },
      required: ["maxItems", "pattern", "format", "scripts"],
      additionalProperties: false,
    };
    const original = JSON.stringify(schema);
    const projected = anthropicStructuredOutputTransportSchema(schema) as {
      properties: {
        scripts: {
          minItems?: number;
          maxItems?: number;
          description: string;
          items: {
            properties: {
              lines: {
                minItems?: number;
                maxItems?: number;
                description: string;
                items: {
                  minLength?: number;
                  maxLength?: number;
                  pattern?: string;
                  description: string;
                };
              };
            };
          };
        };
      };
    };

    assert.equal(JSON.stringify(schema), original);
    const projectedPropertyNames = Object.keys(
      projected.properties as unknown as Record<string, unknown>,
    );
    assert.deepEqual(projectedPropertyNames, ["maxItems", "pattern", "format", "scripts"]);
    assert.equal(projected.properties.scripts.minItems, undefined);
    assert.equal(projected.properties.scripts.maxItems, undefined);
    assert.match(projected.properties.scripts.description, /exactly 3 scripts/i);
    assert.match(projected.properties.scripts.description, /exactly 3 items.*validates/i);
    const lines = projected.properties.scripts.items.properties.lines;
    assert.equal(lines.minItems, undefined);
    assert.equal(lines.maxItems, undefined);
    assert.match(lines.description, /exactly 12 items.*validates/i);
    assert.equal(lines.items.minLength, undefined);
    assert.equal(lines.items.maxLength, undefined);
    assert.equal(lines.items.pattern, undefined);
    assert.match(lines.items.description, /regex pattern.*validated/i);
    assert.doesNotThrow(() => assertAnthropicStructuredOutputTransportSchema(projected));
  });

  it("rejects an unsupported Anthropic wire schema before usage claim or fetch", async () => {
    let calls = 0;
    let claims = 0;
    const rejectBeforeSpend = async (
      schema: Record<string, unknown>,
      expected: RegExp,
    ): Promise<void> => {
      await assert.rejects(claudeStructuredOutput({
        prompt: "Return ok.",
        schemaName: "probe",
        schema,
        model: "claude-sonnet-5",
        deps: {
          apiKey: "test-key",
          messagesUrl: "https://example.test/v1/messages",
          fetch: async () => {
            calls += 1;
            return new Response("should not run", { status: 500 });
          },
          claimUsage: async () => {
            claims += 1;
          },
        },
      }), expected);
    };
    await rejectBeforeSpend({
      type: "object",
      oneOf: [
        {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: false,
        },
      ],
      additionalProperties: false,
    }, /unsupported oneOf/);
    await rejectBeforeSpend({
      type: "object",
      properties: {
        node: { $ref: "#/$defs/node" },
      },
      required: ["node"],
      additionalProperties: false,
      $defs: {
        node: {
          type: "object",
          properties: {
            next: { $ref: "#/$defs/node" },
          },
          required: ["next"],
          additionalProperties: false,
        },
      },
    }, /cannot be recursive/);
    await rejectBeforeSpend({
      type: "object",
      properties: { ok: { type: "boolean", contentEncoding: "base64" } },
      required: ["ok"],
      additionalProperties: false,
    }, /unsupported or unknown contentEncoding/);
    await rejectBeforeSpend({
      type: "object",
      properties: { missing: { $ref: "#/$defs/missing" } },
      required: ["missing"],
      additionalProperties: false,
    }, /unresolved local \$ref/);
    assert.equal(calls, 0);
    assert.equal(claims, 0);
    assert.throws(
      () => assertAnthropicStructuredOutputTransportSchema({ type: "array", maxItems: 3 }),
      /unsupported maxItems/,
    );
  });

  it("sends JSON schema only for structured Anthropic requests and honors stop reasons", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const responses: Array<Record<string, unknown>> = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      const payload = responses.shift() ?? {
        content: [{ type: "text", text: '{"ok":true}' }],
        stop_reason: "end_turn",
      };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const deps = {
      apiKey: "test-key",
      messagesUrl: "https://example.test/v1/messages",
      fetch: fakeFetch,
      claimUsage: async () => undefined,
    };
    const schema = {
      type: "object",
      additionalProperties: false,
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
    };

    assert.deepEqual(await claudeStructuredOutput<{ ok: boolean }>({
      prompt: "Return ok.",
      schemaName: "probe",
      schema,
      model: "claude-sonnet-5",
      temperature: 0.45,
      thinking: { type: "disabled" },
      deps,
    }), { ok: true });
    assert.deepEqual(
      bodies[0]?.output_config,
      { format: { type: "json_schema", schema } },
    );
    assert.deepEqual(bodies[0]?.thinking, { type: "disabled" });
    assert.equal("temperature" in (bodies[0] ?? {}), false);
    assert.match(String(bodies[0]?.system), /schema properties directly on the root object/);
    assert.doesNotMatch(String(bodies[0]?.system), /\bprobe\b/);

    responses.push({ content: [{ type: "text", text: "plain" }], stop_reason: "end_turn" });
    assert.equal(await claudeText({ prompt: "plain", model: "claude-sonnet-5", deps }), "plain");
    assert.equal("output_config" in (bodies[1] ?? {}), false);
    assert.equal("thinking" in (bodies[1] ?? {}), false);
    assert.equal("temperature" in (bodies[1] ?? {}), false);

    responses.push({ content: [{ type: "text", text: "legacy" }], stop_reason: "end_turn" });
    assert.equal(await claudeText({
      prompt: "legacy",
      model: "claude-sonnet-4-5",
      temperature: 0.37,
      deps,
    }), "legacy");
    assert.equal(bodies[2]?.temperature, 0.37);
    assert.equal("thinking" in (bodies[2] ?? {}), false);

    responses.push({ content: [], stop_reason: "refusal" });
    await assert.rejects(
      claudeStructuredOutput({ prompt: "x", schemaName: "probe", schema, model: "claude-sonnet-5", deps }),
      /stopped with refusal/,
    );
    const requestsBeforeTruncation = bodies.length;
    responses.push({
      content: [
        { type: "thinking", thinking: "bounded mock reasoning", signature: "opaque" },
        { type: "text", text: '{"ok":' },
      ],
      stop_reason: "max_tokens",
      usage: { output_tokens: 6300 },
    });
    await assert.rejects(
      claudeStructuredOutput({ prompt: "x", schemaName: "probe", schema, model: "claude-sonnet-5", deps }),
      /reached max_tokens/,
    );
    assert.equal(bodies.length, requestsBeforeTruncation + 1);
  });

  it("can disable transport retries so a paid generation attempt is one HTTP request", async () => {
    let calls = 0;
    let claims = 0;
    const fakeFetch: typeof fetch = async () => {
      calls += 1;
      return new Response("upstream unavailable", { status: 503 });
    };
    await assert.rejects(
      claudeStructuredOutput({
        prompt: "Return ok.",
        schemaName: "probe",
        schema: { type: "object" },
        model: "claude-sonnet-5",
        requestAttempts: 1,
        deps: {
          apiKey: "test-key",
          messagesUrl: "https://example.test/v1/messages",
          fetch: fakeFetch,
          claimUsage: async (kind, model) => {
            assert.equal(kind, "responses");
            assert.equal(model, "claude-sonnet-5");
            claims += 1;
          },
        },
      }),
      /failed \(503\)/,
    );
    assert.equal(calls, 1);
    assert.equal(claims, 1);
  });

  it("keeps the Anthropic deadline armed until the response body is consumed", async () => {
    const fakeFetch: typeof fetch = async (_input, init) => {
      const signal = init?.signal;
      return new Response(new ReadableStream({
        start(controller) {
          signal?.addEventListener("abort", () => {
            controller.error(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const startedAt = Date.now();
    await assert.rejects(
      claudeStructuredOutput({
        prompt: "Return ok.",
        schemaName: "probe",
        schema: { type: "object" },
        model: "claude-sonnet-5",
        timeoutMs: 25,
        requestAttempts: 1,
        deps: {
          apiKey: "test-key",
          messagesUrl: "https://example.test/v1/messages",
          fetch: fakeFetch,
          claimUsage: async () => undefined,
        },
      }),
      /timed out using claude-sonnet-5 for probe/,
    );
    assert.ok(Date.now() - startedAt < 1_000);
  });

  it("hard-rejects at the deadline when a gateway body ignores abort", async () => {
    const fakeFetch: typeof fetch = async () => new Response(new ReadableStream({
      start() {
        // Production replay: headers arrived, but the gateway body neither
        // completed nor reacted to the request AbortSignal.
      },
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const startedAt = Date.now();
    await assert.rejects(
      claudeStructuredOutput({
        prompt: "Return ok.",
        schemaName: "probe",
        schema: { type: "object" },
        model: "claude-sonnet-5",
        timeoutMs: 25,
        requestAttempts: 1,
        deps: {
          apiKey: "test-key",
          messagesUrl: "https://example.test/v1/messages",
          fetch: fakeFetch,
          claimUsage: async () => undefined,
        },
      }),
      /timed out using claude-sonnet-5 for probe/,
    );
    assert.ok(Date.now() - startedAt < 1_000);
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

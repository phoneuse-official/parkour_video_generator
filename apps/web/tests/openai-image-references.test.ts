import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

type OpenAIClientModule = typeof import("../lib/_node/openaiClient");

const managedEnvNames = [
  "GENERATED_DIR",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "VECTORENGINE_API_KEY",
  "VECTORENGINE_BASE_URL",
  "OPENAI_DAILY_IMAGE_LIMIT",
  "OPENAI_IMAGE_GENERATION_MODEL",
  "OPENAI_IMAGE_EDIT_MODEL",
  "OPENAI_IMAGE_GENERATION_FALLBACK_MODEL",
  "OPENAI_HOOK_THUMBNAIL_QUALITY",
  "OPENAI_HOOK_THUMBNAIL_SIZE",
] as const;

describe("OpenAI reference image generation", { concurrency: false }, () => {
  const originalEnv = new Map<string, string | undefined>();
  const originalFetch = globalThis.fetch;
  let generatedDir = "";
  let client: OpenAIClientModule;

  before(async () => {
    for (const name of managedEnvNames) {
      originalEnv.set(name, process.env[name]);
      delete process.env[name];
    }
    generatedDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-image-reference-"));
    process.env.GENERATED_DIR = generatedDir;
    process.env.OPENAI_API_KEY = "mock-key-never-sent";
    process.env.OPENAI_BASE_URL = "https://gateway.example/v1";
    process.env.OPENAI_DAILY_IMAGE_LIMIT = "0";
    client = await import("../lib/_node/openaiClient");
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    for (const name of managedEnvNames) {
      const value = originalEnv.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(generatedDir, { recursive: true, force: true });
  });

  it("sends all reference bytes to /images/edits with explicit avatar settings", async () => {
    const references = [
      {
        bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]),
        mimeType: "image/png",
        filename: "approved-peter.png",
      },
      {
        bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x02]),
        mimeType: "image/jpeg",
        filename: "brand-scene.jpg",
      },
    ];
    const generated = Buffer.from("mock generated avatar");
    let requests = 0;
    globalThis.fetch = (async (input, init) => {
      requests += 1;
      assert.equal(String(input), "https://gateway.example/v1/images/edits");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer mock-key-never-sent");
      assert.ok(init?.signal instanceof AbortSignal);
      assert.ok(init?.body instanceof FormData);

      const form = init.body;
      assert.equal(form.get("model"), "gpt-image-2");
      assert.equal(form.get("prompt"), "Create a unified Cluely interview scene.");
      assert.equal(form.get("size"), "1024x1024");
      assert.equal(form.get("quality"), "medium");
      assert.equal(form.has("input_fidelity"), false);
      assert.equal(form.has("image"), false);

      const uploaded = form.getAll("image[]");
      assert.equal(uploaded.length, references.length);
      for (const [index, entry] of uploaded.entries()) {
        assert.ok(entry instanceof File);
        assert.equal(entry.name, references[index]?.filename);
        assert.equal(entry.type, references[index]?.mimeType);
        assert.deepEqual(
          Buffer.from(await entry.arrayBuffer()),
          references[index]?.bytes,
        );
      }

      return Response.json({ data: [{ b64_json: generated.toString("base64") }] });
    }) as typeof fetch;

    try {
      const result = await client.generateImageWithOpenAIReferences({
        prompt: "Create a unified Cluely interview scene.",
        images: references,
        size: "1024x1024",
        quality: "medium",
        timeoutMs: 150_000,
        requireImages: true,
        requestAttempts: 1,
        allowModelFallback: false,
      });
      assert.deepEqual(result, generated);
      assert.equal(requests, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("fails closed without a reference when requireImages is enabled", async () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      return Response.json({ data: [] });
    }) as typeof fetch;

    try {
      await assert.rejects(
        client.generateImageWithOpenAIReferences({
          prompt: "Reference identity is mandatory.",
          images: [],
          requireImages: true,
        }),
        /requires at least one reference image/i,
      );
      assert.equal(requests, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("uses the Vector Engine gateway when the OpenAI key and base URL are blank", async () => {
    const previousOpenAIKey = process.env.OPENAI_API_KEY;
    const previousOpenAIBase = process.env.OPENAI_BASE_URL;
    process.env.OPENAI_API_KEY = "";
    process.env.OPENAI_BASE_URL = "";
    process.env.VECTORENGINE_API_KEY = "vector-test-key";
    process.env.VECTORENGINE_BASE_URL = "https://vector-gateway.example/v1/";
    globalThis.fetch = (async (input, init) => {
      assert.equal(String(input), "https://vector-gateway.example/v1/images/edits");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer vector-test-key");
      return Response.json({
        data: [{ b64_json: Buffer.from("vector avatar").toString("base64") }],
      });
    }) as typeof fetch;

    try {
      const result = await client.generateImageWithOpenAIReferences({
        prompt: "Use the approved reference through Vector Engine.",
        images: [{ bytes: Buffer.from([1, 2, 3]), mimeType: "image/png" }],
        requestAttempts: 1,
        allowModelFallback: false,
      });
      assert.deepEqual(result, Buffer.from("vector avatar"));
    } finally {
      process.env.OPENAI_API_KEY = previousOpenAIKey ?? "mock-key-never-sent";
      process.env.OPENAI_BASE_URL = previousOpenAIBase ?? "https://gateway.example/v1";
      delete process.env.VECTORENGINE_API_KEY;
      delete process.env.VECTORENGINE_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("accepts sixteen references and rejects a seventeenth instead of truncating", async () => {
    const references = Array.from({ length: 16 }, (_, index) => ({
      bytes: Buffer.from([index]),
      mimeType: "image/png",
      filename: `reference-${index + 1}.png`,
    }));
    let requests = 0;
    globalThis.fetch = (async (_input, init) => {
      requests += 1;
      assert.ok(init?.body instanceof FormData);
      assert.equal(init.body.getAll("image[]").length, 16);
      return Response.json({
        data: [{ b64_json: Buffer.from("sixteen accepted").toString("base64") }],
      });
    }) as typeof fetch;

    try {
      await client.generateImageWithOpenAIReferences({
        prompt: "Use every supplied reference.",
        images: references,
        requestAttempts: 1,
        allowModelFallback: false,
      });
      await assert.rejects(
        client.generateImageWithOpenAIReferences({
          prompt: "Too many references.",
          images: [...references, references[0]!],
        }),
        /supports at most 16 reference images; received 17/i,
      );
      assert.equal(requests, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("honors an explicit image-edit timeout", async () => {
    globalThis.fetch = ((_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      })) as typeof fetch;
    const startedAt = Date.now();

    try {
      await assert.rejects(
        client.generateImageWithOpenAIReferences({
          prompt: "This mocked request must time out.",
          images: [{ bytes: Buffer.from([1]), mimeType: "image/png" }],
          timeoutMs: 25,
          requestAttempts: 1,
          allowModelFallback: false,
        }),
        /image edit timed out/i,
      );
      assert.ok(Date.now() - startedAt < 1_000);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("aborts text image transport when the caller cancels its outer budget", async () => {
    let requests = 0;
    let transportAborted = false;
    globalThis.fetch = ((_input, init) => {
      requests += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            transportAborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    }) as typeof fetch;
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 25);

    try {
      await assert.rejects(
        client.generateImageWithOpenAI("This mocked paid request must be cancelled.", {
          signal: controller.signal,
          timeoutMs: 5_000,
          requestAttempts: 1,
          allowModelFallback: false,
        }),
        /image generation timed out/i,
      );
      assert.equal(requests, 1);
      assert.equal(transportAborted, true);
    } finally {
      clearTimeout(abortTimer);
      globalThis.fetch = originalFetch;
    }
  });

  it("keeps the legacy empty-reference fallback to text image generation", async () => {
    const generated = Buffer.from("mock fallback image");
    globalThis.fetch = (async (input, init) => {
      assert.equal(String(input), "https://gateway.example/v1/images/generations");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      assert.equal(body.model, "gpt-image-2");
      assert.equal(body.size, "1024x1024");
      assert.equal(body.quality, "low");
      return Response.json({ data: [{ b64_json: generated.toString("base64") }] });
    }) as typeof fetch;

    try {
      const result = await client.generateImageWithOpenAIReferences({
        prompt: "Legacy no-reference generation.",
        images: [],
        requestAttempts: 1,
        allowModelFallback: false,
      });
      assert.deepEqual(result, generated);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

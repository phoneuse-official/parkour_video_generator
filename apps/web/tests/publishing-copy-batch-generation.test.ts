import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const root = mkdtempSync(path.join(tmpdir(), "parkourforge-copy-batch-generation-"));
const previousEnvironment = { ...process.env };
const originalFetch = globalThis.fetch;

process.env.PUBLISHING_DB_PATH = path.join(root, "publishing.sqlite");
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "artifacts.sqlite");
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.OPENAI_BASE_URL = "https://openai.test.local/v1";
process.env.OPENAI_STRUCTURED_MODEL = "gpt-4.1-mini";
process.env.OPENAI_DAILY_RESPONSES_LIMIT = "0";

let generation: typeof import("@/lib/publishingAssetGeneration");
let publishing: typeof import("@/lib/publishingStore");
let fetchMode: "success" | "failure" = "success";
let responseCalls = 0;
const responseRequestBodies: string[] = [];

function modelCandidates() {
  return Array.from({ length: 6 }, (_, index) => ({
    captionBody: `Brand-ready insight ${index + 1}: one useful angle, clear context, and no unsupported promise.`,
    hashtags: [
      "#dapital",
      ...Array.from({ length: 3 }, (__, tagIndex) => `#lane${index + 1}tag${tagIndex + 1}`),
    ],
  }));
}

before(async () => {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    assert.equal(url, "https://openai.test.local/v1/responses");
    responseCalls += 1;
    responseRequestBodies.push(String(init?.body));
    if (fetchMode === "failure") {
      return new Response(JSON.stringify({ error: { message: "provider unavailable" } }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      output: [{
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify({ candidates: modelCandidates() }) }],
      }],
      usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  generation = await import("@/lib/publishingAssetGeneration");
  publishing = await import("@/lib/publishingStore");
});

describe("publishing copy batch generation", () => {
  it("returns copy_batch_in_progress without calling the model when another worker owns the batch lease", async () => {
    fetchMode = "success";
    responseCalls = 0;
    responseRequestBodies.length = 0;
    const requestKey = "copy-batch-owned-by-another-worker";
    const payloadHash = createHash("sha256").update(JSON.stringify({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      mode: "brand-auto",
      topic: "",
      count: 5,
    })).digest("hex");
    publishing.reservePublishingAssetGenerationBatch({
      batchKey: requestKey,
      kind: "copy",
      payloadHash,
      companyId: "dapital",
      platform: "tiktok",
      requestedCount: 5,
    });
    const owned = publishing.claimPublishingAssetGenerationBatch({
      batchKey: requestKey,
      workerId: "other-copy-worker",
      leaseMs: 2 * 60 * 1_000,
    });
    assert.ok(owned?.leaseToken);

    const result = await generation.generatePublishingProfileCopyBatch({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      mode: "brand-auto",
      count: 5,
      requestKey,
    });

    assert.equal(responseCalls, 0, "a live foreign lease must short-circuit before fetch/model execution");
    assert.deepEqual(result.copies, []);
    assert.equal(result.errors.length, 5);
    assert.ok(result.errors.every((error) => error.code === "copy_batch_in_progress"));
  });

  it("uses one structured model call for five deduplicated copy bundles", async () => {
    fetchMode = "success";
    responseCalls = 0;
    responseRequestBodies.length = 0;
    const input = {
      companyId: "dapital" as const,
      platform: "tiktok" as const,
      language: "en",
      mode: "brand-auto" as const,
      count: 5,
      requestKey: "copy-batch-one-model-call",
    };
    const result = await generation.generatePublishingProfileCopyBatch(input);

    assert.equal(responseCalls, 1);
    assert.match(responseRequestBodies[0] ?? "", /Do not give investment advice/iu);
    assert.match(responseRequestBodies[0] ?? "", /Do not promise profit, alpha, returns, income/iu);
    assert.equal(result.errors.length, 0);
    assert.equal(result.copies.length, 5);
    assert.equal(new Set(result.copies.map((copy) => copy.captionBody)).size, 5);
    assert.equal(new Set(result.copies.map((copy) => [...copy.hashtags].sort().join(" "))).size, 5);

    const replay = await generation.generatePublishingProfileCopyBatch(input);
    assert.equal(responseCalls, 1, "a completed idempotent replay must not call the model again");
    assert.deepEqual(replay.copies.map((copy) => copy.id), result.copies.map((copy) => copy.id));

    await assert.rejects(
      generation.generatePublishingProfileCopyBatch({
        ...input,
        mode: "guided",
        topic: "global market context",
      }),
      /requestKey is already bound to a different/i,
    );
    assert.equal(responseCalls, 1, "a conflicting payload must be rejected before another model call");
  });

  it("publishes a brand angle, never an internal generation instruction, when the model fails", async () => {
    fetchMode = "failure";
    responseCalls = 0;
    const result = await generation.generatePublishingProfileCopyBatch({
      companyId: "cluely",
      platform: "instagram",
      language: "zh",
      mode: "brand-auto",
      count: 5,
      requestKey: "copy-fallback-publishable-headline",
    });

    assert.equal(responseCalls, 1);
    assert.equal(result.errors.length, 0);
    assert.equal(result.copies.length, 5);
    for (const copy of result.copies) {
      assert.equal(copy.generator, "deterministic-fallback");
      assert.match(copy.captionBody, /^Cluely · /u);
      assert.doesNotMatch(copy.captionBody, /为\s*Cluely\s*生成|Create evergreen|prompt|instructions/iu);
    }
  });

  it("fills repeated maximum-size brand-auto batches without a topic when the model is unavailable", async () => {
    fetchMode = "failure";
    responseCalls = 0;
    const results = [];
    for (let batch = 0; batch < 12; batch += 1) {
      results.push(await generation.generatePublishingProfileCopyBatch({
        companyId: "dapital",
        platform: "instagram",
        language: "en",
        mode: "brand-auto",
        count: 60,
        requestKey: `copy-fallback-max-batch-${batch}`,
      }));
    }

    assert.equal(responseCalls, 12);
    for (const result of results) {
      assert.equal(result.errors.length, 0);
      assert.equal(result.copies.length, 60);
      assert.equal(new Set(result.copies.map((copy) => copy.captionBody)).size, 60);
      assert.equal(new Set(result.copies.map((copy) => [...copy.hashtags].sort().join(" "))).size, 60);
      assert.ok(result.copies.every((copy) => copy.metadata.copyMode === "brand-auto"));
    }
    assert.equal(
      new Set(results.flatMap((result) => result.copies).map((copy) => copy.captionBody)).size,
      720,
    );
  });
});

after(async () => {
  publishing.closePublishingStoreForTests();
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in previousEnvironment)) delete process.env[key];
  }
  Object.assign(process.env, previousEnvironment);
  await rm(root, { recursive: true, force: true });
});

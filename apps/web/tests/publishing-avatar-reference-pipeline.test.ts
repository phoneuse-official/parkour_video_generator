import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";

const root = mkdtempSync(path.join(tmpdir(), "parkourforge-avatar-reference-pipeline-"));
const previousEnvironment = { ...process.env };
const originalFetch = globalThis.fetch;

process.env.GENERATED_DIR = path.join(root, "generated");
process.env.PUBLISHING_DB_PATH = path.join(root, "publishing.sqlite");
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "artifacts.sqlite");
// These tests cover the STRICT release-gate behavior, which is now opt-in
// (operator 2026-07-19 made the lenient gate the default).
process.env.PUBLISHING_AVATAR_STRICT_QA = "1";
process.env.PUBLISHING_AVATAR_MAX_ATTEMPTS = "2";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.OPENAI_BASE_URL = "https://openai.test.local/v1";
process.env.OPENAI_IMAGE_EDIT_MODEL = "gpt-image-2";
process.env.OPENAI_STRUCTURED_MODEL = "gpt-4.1-mini";
process.env.OPENAI_DAILY_RESPONSES_LIMIT = "0";
process.env.OPENAI_DAILY_IMAGE_LIMIT = "0";
process.env.VIDEO_WORKER_RUNTIME_DIR = path.join(root, "worker-runtime");

let generation: typeof import("@/lib/publishingAssetGeneration");
let publishing: typeof import("@/lib/publishingStore");
let brandAssets: typeof import("@/lib/publishingBrandAssets");
let characterAssets: typeof import("@/lib/companyCharacterAssets");
let generatedCandidate: Buffer;
const requests: Array<{ url: string; init?: RequestInit }> = [];
const approvedQa = {
  approved: true,
  characterIdentityMatch: true,
  brandedOutfitMatch: true,
  companySceneMatch: true,
  exactlyOneCharacter: true,
  circleCropSafe: true,
  noUnapprovedReadableText: true,
  correction: "",
};
let qaQueue: Array<typeof approvedQa> = [];
let identityResponseQueue: Array<{ candidates: Array<{ displayName: string; bio: string }> }> = [];

before(async () => {
  generatedCandidate = await sharp({
    create: {
      width: 1024,
      height: 1024,
      channels: 4,
      background: { r: 16, g: 28, b: 44, alpha: 1 },
    },
  }).png().toBuffer();
  const uploadsRoot = path.join(process.env.VIDEO_WORKER_RUNTIME_DIR!, "character_uploads");
  const stewieReferencePath = path.join(uploadsRoot, "cluely-stewie-test.png");
  await mkdir(uploadsRoot, { recursive: true });
  await writeFile(stewieReferencePath, await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: { r: 33, g: 117, b: 219, alpha: 1 },
    },
  }).png().toBuffer());
  await writeFile(path.join(uploadsRoot, "characters.json"), JSON.stringify({
    characters: [{
      id: "stewie_cluely_test",
      name: "Cluely Stewie",
      slot: "left",
      asset_path: stewieReferencePath,
      description: "Approved Cluely Stewie workflow reference",
      brandName: "Cluely",
    }],
  }));
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url === "https://openai.test.local/v1/images/edits") {
      return new Response(JSON.stringify({
        data: [{ b64_json: generatedCandidate.toString("base64") }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url === "https://openai.test.local/v1/responses") {
      const requestBody = JSON.parse(String(init?.body)) as {
        text?: { format?: { name?: string } };
      };
      const identityResponse = requestBody.text?.format?.name === "publishing_profile_identity_candidates"
        ? identityResponseQueue.shift()
        : undefined;
      return new Response(JSON.stringify({
        output: [{
          type: "message",
          content: [{
            type: "output_text",
            text: JSON.stringify(identityResponse ?? qaQueue.shift() ?? approvedQa),
          }],
        }],
        usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`Unexpected network request in test: ${url}`);
  };
  generation = await import("@/lib/publishingAssetGeneration");
  publishing = await import("@/lib/publishingStore");
  brandAssets = await import("@/lib/publishingBrandAssets");
  characterAssets = await import("@/lib/companyCharacterAssets");
});

describe("publishing avatar reference pipeline", () => {
  it("returns bundle_in_progress without calling identity or image models when another worker owns the batch lease", async () => {
    requests.length = 0;
    const requestKey = "avatar-batch-owned-by-another-worker";
    const reference = (await characterAssets.listCompanyCharacterReferences("dapital"))
      .find((candidate) => candidate.id === "peter_dapital");
    assert.ok(reference);
    const characterReferenceHash = createHash("sha256")
      .update(await readFile(reference.assetPath))
      .digest("hex");
    const payloadHash = createHash("sha256").update(JSON.stringify({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      characterReferenceHash,
      count: 1,
      brief: "",
    })).digest("hex");
    publishing.reservePublishingAssetGenerationBatch({
      batchKey: requestKey,
      kind: "profile-bundle",
      payloadHash,
      companyId: "dapital",
      platform: "tiktok",
      requestedCount: 1,
    });
    const owned = publishing.claimPublishingAssetGenerationBatch({
      batchKey: requestKey,
      workerId: "other-avatar-worker",
      leaseMs: 15 * 60 * 1_000,
    });
    assert.ok(owned?.leaseToken);

    const result = await generation.generatePublishingProfileBundles({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      count: 1,
      requestKey,
    });

    assert.deepEqual(requests, [], "a live foreign lease must short-circuit before identity, image, or QA models");
    assert.deepEqual(result.bundles, []);
    assert.deepEqual(result.errors.map((error) => error.code), ["bundle_in_progress"]);
  });

  it("sends the approved Peter bytes to GPT Image 2 and stores only a QA-approved full scene", async () => {
    requests.length = 0;
    qaQueue = [approvedQa];
    const profile = {
      companyId: "dapital" as const,
      platform: "tiktok" as const,
      profileLabel: "Dapital Research Peter",
      vertical: "global market research",
      language: "en",
    };
    const asset = await generation.generatePublishingProfileAvatar({
      ...profile,
      profileKey: generation.publishingAssetProfileKey(profile),
      characterReferenceId: "peter_dapital",
    });

    assert.equal(requests.length, 2);
    assert.equal(requests[0]?.url, "https://openai.test.local/v1/images/edits");
    assert.ok(requests[0]?.init?.body instanceof FormData);
    const form = requests[0]?.init?.body as FormData;
    assert.equal(form.get("model"), "gpt-image-2");
    assert.equal(form.get("size"), "1024x1024");
    assert.equal(form.get("quality"), "medium");
    assert.equal(form.getAll("image[]").length, 1);
    const suppliedReference = form.getAll("image[]")[0];
    assert.ok(suppliedReference instanceof Blob);
    assert.ok(suppliedReference.size > 1_000);
    assert.match(String(form.get("prompt")), /full-scene reference-guided image edit/i);
    assert.match(String(form.get("prompt")), /do not paste the reference cutout/i);
    assert.equal(form.has("input_fidelity"), false);
    assert.equal(requests[1]?.url, "https://openai.test.local/v1/responses");
    assert.ok(!requests.some((request) => request.url.endsWith("/images/generations")));

    assert.equal(asset.provider, "openai-reference-generation+automated-qa");
    assert.equal(asset.model, "gpt-image-2");
    assert.equal(asset.metadata.brandLockMode, "reference-generated-qa-gated");
    assert.equal(asset.metadata.characterReferenceId, "peter_dapital");
    assert.match(
      String(asset.metadata.companyThemeKey),
      /^(market-research|risk|portfolio|macro|housing|supply-chain|export|market-signals)$/,
    );
    assert.equal(
      (asset.metadata.brandLockCompliance as Record<string, unknown>).automatedVisualQaPassed,
      true,
    );
    assert.equal(asset.metadata.foregroundTransform, undefined);
    const saved = await readFile(asset.filePath);
    const metadata = await sharp(saved).metadata();
    assert.equal(metadata.width, 1024);
    assert.equal(metadata.height, 1024);
  });

  it("retries one rejected candidate and fails closed without storing an avatar", async () => {
    requests.length = 0;
    const rejectedQa = {
      ...approvedQa,
      approved: false,
      brandedOutfitMatch: false,
      correction: "Match the approved black Dapital shirt and chest branding more closely.",
    };
    qaQueue = [rejectedQa, rejectedQa];
    const profile = {
      companyId: "dapital" as const,
      platform: "tiktok" as const,
      profileLabel: "Dapital QA Failure",
      vertical: "risk management education",
      language: "en",
    };
    const profileKey = generation.publishingAssetProfileKey(profile);
    await assert.rejects(
      generation.generatePublishingProfileAvatar({
        ...profile,
        profileKey,
        characterReferenceId: "peter_dapital",
      }),
      /did not pass.*release gate/i,
    );
    assert.deepEqual(
      requests.map((request) => request.url),
      [
        "https://openai.test.local/v1/images/edits",
        "https://openai.test.local/v1/responses",
        "https://openai.test.local/v1/images/edits",
        "https://openai.test.local/v1/responses",
      ],
    );
    const secondImagePrompt = String((requests[2]?.init?.body as FormData).get("prompt"));
    assert.match(secondImagePrompt, /AUTOMATED RELEASE-GATE CORRECTION/i);
    assert.match(secondImagePrompt, /approved black Dapital shirt/i);
    assert.deepEqual(publishing.listPublishingProfileAvatars({ profileKey }), []);
  });

  it("stores the actual corrected prompt when the QA retry succeeds", async () => {
    requests.length = 0;
    const correction = "Match the approved blue shirt and preserve the exact Cluely character proportions.";
    qaQueue = [{ ...approvedQa, approved: false, brandedOutfitMatch: false, correction }, approvedQa];
    const profile = {
      companyId: "cluely" as const,
      platform: "instagram" as const,
      profileLabel: "Cluely Corrected Scene",
      vertical: "live conversation confidence",
      language: "en",
    };
    const asset = await generation.generatePublishingProfileAvatar({
      ...profile,
      profileKey: generation.publishingAssetProfileKey(profile),
      characterReferenceId: "peter_cluely",
    });

    assert.equal(requests.length, 4);
    assert.match(asset.prompt, /AUTOMATED RELEASE-GATE CORRECTION/u);
    assert.match(asset.prompt, /approved blue shirt/u);
    assert.equal(asset.metadata.generationAttempt, 2);
    assert.equal(asset.metadata.qaCorrectionApplied, true);
  });

  it("keeps Stewie avatars paired with Stewie display names and identity prompts", async () => {
    requests.length = 0;
    qaQueue = [approvedQa];
    identityResponseQueue = [{
      candidates: Array.from({ length: 8 }, (_, index) => ({
        displayName: `Peter Call Coach ${index + 1}`,
        bio: `Peter helps people handle live call pressure with practical context, edition ${index + 1}.`,
      })),
    }];
    const result = await generation.generatePublishingProfileBundles({
      companyId: "cluely",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "stewie_cluely_test",
      count: 1,
      requestKey: "stewie-identity-bundle-test",
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.bundles.length, 1);
    assert.match(result.bundles[0]?.identity.displayName ?? "", /Stewie/u);
    assert.doesNotMatch(result.bundles[0]?.identity.displayName ?? "", /Peter/u);
    assert.doesNotMatch(result.bundles[0]?.identity.bio ?? "", /Peter/u);
    const identityRequest = requests.find((request) => request.url.endsWith("/responses"));
    assert.ok(identityRequest);
    assert.match(String(identityRequest.init?.body), /branded stewie content network/iu);
  });

  it("reclaims and completes an interrupted reserved bundle with the same request key", async () => {
    requests.length = 0;
    qaQueue = [approvedQa];
    const batchKey = "resume-avatar-bundle-test";
    const scene = brandAssets.selectPublishingAvatarScene({
      companyId: "dapital",
      seedKey: batchKey,
      batchOrdinal: 0,
      usedVisualSignatures: [],
    });
    const displayName = "Dapital Resumed Research";
    const profile = {
      companyId: "dapital" as const,
      platform: "tiktok" as const,
      profileLabel: displayName,
      vertical: scene.vertical,
      language: "en",
    };
    const reference = (await characterAssets.listCompanyCharacterReferences("dapital"))
      .find((candidate) => candidate.id === "peter_dapital");
    assert.ok(reference);
    const referenceHash = createHash("sha256").update(await readFile(reference.assetPath)).digest("hex");
    const batchPayloadHash = createHash("sha256").update(JSON.stringify({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      characterReferenceHash: referenceHash,
      count: 1,
      brief: "",
    })).digest("hex");
    const reserved = publishing.reservePublishingProfileIdentityBundle({
      ...profile,
      profileKey: generation.publishingAssetProfileKey(profile),
      batchKey,
      batchOrdinal: 0,
      requestKey: `${batchKey}:avatar:0`,
      generationKey: `${batchKey}:avatar:0`,
      displayName,
      bio: "Evidence-first Dapital research scenes without hype or profit promises.",
      themeKey: scene.laneKey,
      themeLabel: scene.laneLabel,
      visualSignature: scene.visualSignature,
      characterReferenceId: reference.id,
      characterReferenceHash: referenceHash,
      metadata: {
        batchSize: 1,
        batchPayloadHash,
        identityGenerator: "test",
        identityPromptVersion: "publishing-profile-identity-v1",
        imagePromptVersion: "account-avatar-reference-scene-v3",
        compositionKey: scene.compositionKey,
        scene,
      },
    });
    assert.equal(reserved.status, "reserved");

    const result = await generation.generatePublishingProfileBundles({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      count: 1,
      requestKey: batchKey,
    });
    assert.equal(result.errors.length, 0);
    assert.equal(result.bundles.length, 1);
    assert.equal(result.bundles[0]?.identity.displayName, displayName);
    assert.equal(
      publishing.getPublishingProfileIdentityBundle(reserved.id)?.status,
      "ready",
    );
    assert.deepEqual(
      requests.map((request) => request.url),
      [
        "https://openai.test.local/v1/images/edits",
        "https://openai.test.local/v1/responses",
      ],
    );
  });

  it("fills only a missing ordinal when recovering a partially reserved two-item batch", async () => {
    requests.length = 0;
    qaQueue = [approvedQa, approvedQa];
    identityResponseQueue = [{
      candidates: Array.from({ length: 8 }, (_, index) => ({
        displayName: `Dapital Partial Recovery One ${index + 1}`,
        bio: `A distinct evidence-first market identity for the missing recovery slot, edition ${index + 1}.`,
      })),
    }];
    const batchKey = "partial-avatar-bundle-test";
    const scene = brandAssets.selectPublishingAvatarScene({
      companyId: "dapital",
      seedKey: batchKey,
      batchOrdinal: 0,
      usedVisualSignatures: [],
    });
    const displayName = "Dapital Partial Recovery Zero";
    const profile = {
      companyId: "dapital" as const,
      platform: "tiktok" as const,
      profileLabel: displayName,
      vertical: scene.vertical,
      language: "en",
    };
    const reference = (await characterAssets.listCompanyCharacterReferences("dapital"))
      .find((candidate) => candidate.id === "peter_dapital");
    assert.ok(reference);
    const referenceHash = createHash("sha256").update(await readFile(reference.assetPath)).digest("hex");
    const batchPayloadHash = createHash("sha256").update(JSON.stringify({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      characterReferenceHash: referenceHash,
      count: 2,
      brief: "",
    })).digest("hex");
    const existingOrdinal = publishing.reservePublishingProfileIdentityBundle({
      ...profile,
      profileKey: generation.publishingAssetProfileKey(profile),
      batchKey,
      batchOrdinal: 0,
      requestKey: `${batchKey}:avatar:0`,
      generationKey: `${batchKey}:avatar:0`,
      displayName,
      bio: "The preserved first identity for a partially reserved Dapital batch.",
      themeKey: scene.laneKey,
      themeLabel: scene.laneLabel,
      visualSignature: scene.visualSignature,
      characterReferenceId: reference.id,
      characterReferenceHash: referenceHash,
      metadata: {
        batchSize: 2,
        batchPayloadHash,
        identityGenerator: "test",
        identityPromptVersion: "publishing-profile-identity-v1",
        imagePromptVersion: "account-avatar-reference-scene-v3",
        compositionKey: scene.compositionKey,
        scene,
      },
    });

    const result = await generation.generatePublishingProfileBundles({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      count: 2,
      requestKey: batchKey,
    });

    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.bundles.map((bundle) => bundle.index), [0, 1]);
    assert.equal(result.bundles[0]?.bundleId, existingOrdinal.id);
    assert.equal(result.bundles[0]?.identity.displayName, displayName);
    const stored = publishing.listPublishingProfileIdentityBundles({ batchKey });
    assert.equal(stored.length, 2);
    assert.deepEqual(stored.map((bundle) => bundle.batchOrdinal).sort(), [0, 1]);
    assert.ok(stored.every((bundle) => bundle.status === "ready" && bundle.avatarAssetId));
    const responseSchemas = requests
      .filter((request) => request.url.endsWith("/responses"))
      .map((request) => (JSON.parse(String(request.init?.body)) as {
        text?: { format?: { name?: string } };
      }).text?.format?.name);
    assert.equal(
      responseSchemas.filter((name) => name === "publishing_profile_identity_candidates").length,
      1,
      "only the missing ordinal should require a new identity candidate pool",
    );
    assert.equal(requests.filter((request) => request.url.endsWith("/images/edits")).length, 2);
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

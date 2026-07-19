import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { NextRequest } from "next/server";

import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";

const environment = process.env;
const previous = {
  productionWorkerBaseUrl: environment.PRODUCTION_WORKER_BASE_URL,
  workerProxyToken: environment.WORKER_PROXY_TOKEN,
  publishingDbPath: environment.PUBLISHING_DB_PATH,
  renderArtifactDbPath: environment.RENDER_ARTIFACT_DB_PATH,
};
const root = mkdtempSync(path.join(tmpdir(), "parkourforge-publishing-assets-route-"));
environment.PRODUCTION_WORKER_BASE_URL = "";
environment.WORKER_PROXY_TOKEN = "publishing-assets-route-test-token";
environment.PUBLISHING_DB_PATH = path.join(root, "publishing.sqlite");
environment.RENDER_ARTIFACT_DB_PATH = path.join(root, "artifacts.sqlite");

let route: typeof import("../app/api/publishing/assets/route");
let publishing: typeof import("@/lib/publishingStore");
let generation: typeof import("@/lib/publishingAssetGeneration");
let characterAssets: typeof import("@/lib/companyCharacterAssets");

before(async () => {
  route = await import(`../app/api/publishing/assets/route.ts?publishingAssets=${Date.now()}`);
  publishing = await import("@/lib/publishingStore");
  generation = await import("@/lib/publishingAssetGeneration");
  characterAssets = await import("@/lib/companyCharacterAssets");
});

function request(body: string | Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/publishing/assets", {
    method: "POST",
    headers: internalWorkerProxyHeaders({ "Content-Type": "application/json" }),
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const validBase = {
  companyId: "dapital",
  platform: "tiktok",
  profileLabel: "Dapital Markets One",
  vertical: "global market education",
  language: "en",
};

async function expectBadRequest(
  body: string | Record<string, unknown>,
  errorPattern: RegExp,
): Promise<void> {
  const response = await route.POST(request(body));
  const payload = await response.json() as { error?: string };
  assert.equal(response.status, 400);
  assert.match(payload.error ?? "", errorPattern);
}

describe("standalone publishing assets API", () => {
  it("lists companies and branded character references without imported accounts or tasks", async () => {
    assert.equal(publishing.listPublishingAccounts().length, 0);
    assert.equal(publishing.listPublicationTasks().length, 0);

    const response = await route.GET(new NextRequest("http://localhost/api/publishing/assets", {
      headers: internalWorkerProxyHeaders(),
    }));
    const payload = await response.json() as {
      companies?: Array<{ id: string; availableCharacterCount: number }>;
      characters?: Array<{ id: string; companyId: string; kind: string; previewHref?: string }>;
      profiles?: unknown[];
      recentAvatars?: unknown[];
      recentCopy?: unknown[];
      recentBundles?: unknown[];
    };

    assert.equal(response.status, 200);
    assert.ok(payload.companies?.some((company) => company.id === "dapital"));
    assert.ok(payload.companies?.find((company) => company.id === "dapital")?.availableCharacterCount);
    assert.ok(payload.characters?.some((character) =>
      character.companyId === "dapital" && character.id === "peter_dapital" && character.kind === "peter"
    ));
    assert.deepEqual(payload.profiles, []);
    assert.deepEqual(payload.recentAvatars, []);
    assert.deepEqual(payload.recentCopy, []);
    assert.deepEqual(payload.recentBundles, []);

    const previewHref = payload.characters?.find((character) => character.id === "peter_dapital")?.previewHref;
    assert.ok(previewHref);
    const preview = await route.GET(new NextRequest(new URL(previewHref, "http://localhost"), {
      headers: internalWorkerProxyHeaders(),
    }));
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/png");
    assert.ok((await preview.arrayBuffer()).byteLength > 1000);
  });

  it("rejects malformed JSON before generation", async () => {
    await expectBadRequest("{not-json", /Body must be JSON/i);
  });

  it("rejects invalid action, company, platform, profile, vertical, language, and topic", async () => {
    await expectBadRequest({ ...validBase, action: "unknown" }, /Unknown action/i);
    await expectBadRequest({ ...validBase, action: "generate-copy", companyId: "unknown" }, /visible companyId/i);
    await expectBadRequest({ ...validBase, action: "generate-copy", platform: "facebook" }, /platform must be/i);
    await expectBadRequest({ ...validBase, action: "generate-copy", profileLabel: "   " }, /profileLabel must contain/i);
    await expectBadRequest({ ...validBase, action: "generate-copy", vertical: "x" }, /vertical must contain/i);
    await expectBadRequest({ ...validBase, action: "generate-copy", language: "english" }, /short language code/i);
    await expectBadRequest({
      ...validBase,
      action: "generate-copy",
      profileKey: "asset-profile:dapital:tiktok:wrong-profile",
      topic: "A long enough topic that must not call a model.",
    }, /profileKey does not match/i);
    await expectBadRequest({
      action: "generate-profile-bundles",
      companyId: "dapital",
      platform: "tiktok",
      characterReferenceId: "peter_dapital",
      count: 0,
      requestKey: "avatar-batch-test",
    }, /count must be an integer from 1 to 60/i);
    await expectBadRequest({
      action: "generate-copy-batch",
      mode: "guided",
      companyId: "dapital",
      platform: "tiktok",
      count: 1,
      requestKey: "copy-batch-test",
      topic: "  ",
    }, /topic must contain at least 1 character/i);
  });

  it("requires a branded character reference for avatar generation", async () => {
    await expectBadRequest({ ...validBase, action: "generate-avatar" }, /characterReferenceId must contain/i);
  });

  it("returns an idempotent profile bundle without requiring manual profile fields", async () => {
    const batchKey = "avatar-route-idempotency-test";
    const displayName = "Dapital Macro Peter";
    const vertical = "macro economy education";
    const profileKey = generation.publishingAssetProfileKey({
      companyId: "dapital",
      platform: "tiktok",
      profileLabel: displayName,
      vertical,
      language: "en",
    });
    const reference = (await characterAssets.listCompanyCharacterReferences("dapital"))
      .find((candidate) => candidate.id === "peter_dapital");
    assert.ok(reference);
    const characterReferenceHash = createHash("sha256")
      .update(await readFile(reference.assetPath))
      .digest("hex");
    const batchPayloadHash = createHash("sha256").update(JSON.stringify({
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      characterReferenceHash,
      count: 1,
      brief: "",
    })).digest("hex");
    const reserved = publishing.reservePublishingProfileIdentityBundle({
      profileKey,
      profileLabel: displayName,
      companyId: "dapital",
      platform: "tiktok",
      vertical,
      language: "en",
      batchKey,
      batchOrdinal: 0,
      requestKey: `${batchKey}:avatar:0`,
      generationKey: `${batchKey}:avatar:0`,
      displayName,
      bio: "Calm global-market context without profit promises or hype.",
      themeKey: "macro",
      themeLabel: "Macro and employment",
      visualSignature: "publishing-avatar-v1:dapital:macro:route-test",
      characterReferenceId: "peter_dapital",
      characterReferenceHash,
      metadata: { batchSize: 1, batchPayloadHash },
    });
    const claimed = publishing.claimPublishingProfileIdentityBundle({
      bundleId: reserved.id,
      workerId: "route-test-worker",
    });
    assert.ok(claimed?.leaseToken);
    const avatar = publishing.registerPublishingProfileAvatar({
      profileKey,
      profileLabel: displayName,
      companyId: "dapital",
      platform: "tiktok",
      vertical,
      language: "en",
      filePath: path.join(root, "route-idempotent-avatar.png"),
      href: "/generated/account-avatars/route-idempotent-avatar.png",
      prompt: "reference-scene test prompt",
      promptVersion: "account-avatar-reference-scene-v3",
      content: Buffer.from("route-idempotent-avatar-content"),
      provider: "test",
      model: "gpt-image-2",
      metadata: {
        displayName,
        bio: reserved.bio,
        platform: "tiktok",
        vertical,
        language: "en",
        companyThemeKey: "macro",
        themeLabel: "Macro and employment",
        contentLane: vertical,
        characterReferenceId: "peter_dapital",
        characterReferenceHash: reserved.characterReferenceHash,
      },
    });
    publishing.finalizePublishingProfileIdentityBundle({
      bundleId: reserved.id,
      workerId: "route-test-worker",
      leaseToken: claimed.leaseToken,
      avatarAssetId: avatar.id,
    });

    const response = await route.POST(request({
      action: "generate-profile-bundles",
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      count: 1,
      requestKey: batchKey,
    }));
    const payload = await response.json() as {
      bundles?: Array<{
        identity?: { displayName?: string; bio?: string };
        avatar?: { metadata?: Record<string, unknown> };
      }>;
    };
    assert.equal(response.status, 200);
    assert.equal(payload.bundles?.length, 1);
    assert.equal(payload.bundles?.[0]?.identity?.displayName, displayName);
    assert.equal(payload.bundles?.[0]?.identity?.bio, reserved.bio);
    const serialized = JSON.stringify(payload);
    assert.doesNotMatch(serialized, /filePath|reference-scene test prompt|leaseToken|providerError|characterReferenceHash/i);

    const conflict = await route.POST(request({
      action: "generate-profile-bundles",
      companyId: "dapital",
      platform: "tiktok",
      language: "en",
      characterReferenceId: "peter_dapital",
      count: 2,
      requestKey: batchKey,
    }));
    assert.equal(conflict.status, 409);
    assert.match(String((await conflict.json() as { error?: string }).error), /different batch payload/i);
  });

  it("supports brand-auto copy without a topic and guided copy with a short Chinese topic", async () => {
    for (const fixture of [
      {
        requestKey: "brand-auto-route-test",
        mode: "brand-auto" as const,
        topic: "",
        vertical: "Dapital publishing copy",
        captionBody: "Market context matters more than a loud promise or a single chart.",
      },
      {
        requestKey: "guided-zh-route-test",
        mode: "guided" as const,
        topic: "会议",
        vertical: "Dapital publishing copy",
        captionBody: "会议中的一个小细节，会改变你理解整件事的方式。",
      },
    ]) {
      const profileLabel = "Dapital tiktok copy";
      const profileKey = generation.publishingAssetProfileKey({
        companyId: "dapital",
        platform: "tiktok",
        profileLabel,
        vertical: fixture.vertical,
        language: "en",
      });
      const batchPayloadHash = createHash("sha256").update(JSON.stringify({
        companyId: "dapital",
        platform: "tiktok",
        language: "en",
        mode: fixture.mode,
        topic: fixture.topic,
        count: 1,
      })).digest("hex");
      publishing.reservePublishingProfileCopyAsset({
        profileKey,
        profileLabel,
        companyId: "dapital",
        platform: "tiktok",
        vertical: fixture.vertical,
        language: "en",
        generationKey: `${fixture.requestKey}:copy:0`,
        sourceKey: `route-test:${fixture.mode}`,
        sourceText: fixture.topic || "A generic Dapital market-context brief.",
        captionBody: fixture.captionBody,
        hashtags: fixture.mode === "brand-auto"
          ? [
              "#dapital", "#globalmarkets", "#marketcontext", "#risk", "#research",
              "#finance", "#investing", "#explained", "#learn", "#brandauto",
            ]
          : [
              "#dapital", "#meetingstrategy", "#communicationtips", "#meetingprep", "#workplace",
              "#agendaplanning", "#decisionmaking", "#clearcommunication", "#meetingnotes", "#guided",
            ],
        generator: "test",
        promptVersion: "publishing-copy-v2",
        metadata: {
          profileLabel,
          copyMode: fixture.mode,
          batchKey: fixture.requestKey,
          batchSize: 1,
          batchOrdinal: 0,
          batchPayloadHash,
        },
      });
      const response = await route.POST(request({
        action: "generate-copy-batch",
        mode: fixture.mode,
        companyId: "dapital",
        platform: "tiktok",
        language: "en",
        count: 1,
        requestKey: fixture.requestKey,
        ...(fixture.mode === "guided" ? { topic: fixture.topic } : {}),
      }));
      const payload = await response.json() as { copies?: Array<{ captionBody?: string }> };
      assert.equal(response.status, 200);
      assert.equal(payload.copies?.length, 1);
      assert.equal(payload.copies?.[0]?.captionBody, fixture.captionBody);
    }
  });
});

after(() => {
  publishing.closePublishingStoreForTests();
  if (previous.productionWorkerBaseUrl === undefined) delete environment.PRODUCTION_WORKER_BASE_URL;
  else environment.PRODUCTION_WORKER_BASE_URL = previous.productionWorkerBaseUrl;
  if (previous.workerProxyToken === undefined) delete environment.WORKER_PROXY_TOKEN;
  else environment.WORKER_PROXY_TOKEN = previous.workerProxyToken;
  if (previous.publishingDbPath === undefined) delete environment.PUBLISHING_DB_PATH;
  else environment.PUBLISHING_DB_PATH = previous.publishingDbPath;
  if (previous.renderArtifactDbPath === undefined) delete environment.RENDER_ARTIFACT_DB_PATH;
  else environment.RENDER_ARTIFACT_DB_PATH = previous.renderArtifactDbPath;
});

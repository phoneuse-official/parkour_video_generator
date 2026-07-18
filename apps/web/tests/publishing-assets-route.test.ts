import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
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

before(async () => {
  route = await import(`../app/api/publishing/assets/route.ts?publishingAssets=${Date.now()}`);
  publishing = await import("@/lib/publishingStore");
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
    await expectBadRequest({ ...validBase, action: "generate-copy", topic: "too short" }, /topic must contain/i);
  });

  it("requires a branded character reference for avatar generation", async () => {
    await expectBadRequest({ ...validBase, action: "generate-avatar" }, /characterReferenceId must contain/i);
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

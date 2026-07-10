import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, it } from "node:test";

import { NextRequest } from "next/server";

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-quality-route-"));
const environment = process.env as Record<string, string | undefined>;
const original = {
  NODE_ENV: environment.NODE_ENV,
  GENERATED_DIR: environment.GENERATED_DIR,
  RENDER_ARTIFACT_DB_PATH: environment.RENDER_ARTIFACT_DB_PATH,
  WORKER_PROXY_TOKEN: environment.WORKER_PROXY_TOKEN,
  PRODUCTION_WORKER_BASE_URL: environment.PRODUCTION_WORKER_BASE_URL,
};
environment.NODE_ENV = "production";
environment.GENERATED_DIR = root;
environment.RENDER_ARTIFACT_DB_PATH = path.join(root, "history", "artifacts.sqlite");
environment.WORKER_PROXY_TOKEN = "quality-route-secret";
delete environment.PRODUCTION_WORKER_BASE_URL;

let store: typeof import("../lib/renderArtifactStore");
let route: typeof import("../app/api/quality/artifacts/route");

before(async () => {
  store = await import("../lib/renderArtifactStore");
  route = await import("../app/api/quality/artifacts/route");
  for (let index = 1; index <= 3; index += 1) {
    store.upsertRenderArtifact({
      id: `production:${index}`,
      variantId: `variant-${index}`,
      companyId: "dapital",
      pipeline: "production",
      role: "render",
      groupId: "route-page",
      title: `Video ${index}`,
      filePath: path.join(root, `${index}.mp4`),
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
    });
  }
  const sqliteModule = (process as unknown as {
    getBuiltinModule?: (id: string) => { DatabaseSync?: new (filename: string) => {
      exec: (sql: string) => void;
      close: () => void;
    } };
  }).getBuiltinModule?.("node:sqlite");
  assert.ok(sqliteModule?.DatabaseSync);
  const database = new sqliteModule.DatabaseSync(environment.RENDER_ARTIFACT_DB_PATH!);
  database.exec("UPDATE render_artifacts SET updated_at='2026-07-10T00:00:00.000Z'");
  database.close();
});

after(() => {
  store.closeRenderArtifactStoreForTests();
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete environment[key];
    else environment[key] = value;
  }
});

function request(query: string): NextRequest {
  return new NextRequest(`https://app.example/api/quality/artifacts?${query}`, {
    headers: { "X-ParkourForge-Worker-Proxy-Token": "quality-route-secret" },
  });
}

it("returns and consumes a composite cursor when timestamps are identical", async () => {
  const firstResponse = await route.GET(request("pipeline=production&limit=2"));
  assert.equal(firstResponse.status, 200);
  const first = await firstResponse.json() as {
    artifacts: Array<{ id: string }>;
    nextCursor: string | null;
  };
  assert.deepEqual(first.artifacts.map((artifact) => artifact.id), ["production:3", "production:2"]);
  assert.match(first.nextCursor ?? "", /^2026-07-10T00:00:00\.000Z\|production%3A2$/);

  const secondResponse = await route.GET(request(
    `pipeline=production&limit=2&before=${encodeURIComponent(first.nextCursor!)}`,
  ));
  assert.equal(secondResponse.status, 200);
  const second = await secondResponse.json() as {
    artifacts: Array<{ id: string }>;
    nextCursor: string | null;
  };
  assert.deepEqual(second.artifacts.map((artifact) => artifact.id), ["production:1"]);
  assert.equal(second.nextCursor, null);
});

it("exposes authenticated schema and integrity health", async () => {
  const response = await route.GET(request("health=true"));
  assert.equal(response.status, 200);
  const payload = await response.json() as {
    ok: boolean;
    health: { schemaVersion: number; integrity: string[] };
  };
  assert.equal(payload.ok, true);
  assert.equal(payload.health.schemaVersion, store.RENDER_ARTIFACT_SCHEMA_VERSION);
  assert.deepEqual(payload.health.integrity, ["ok"]);
});

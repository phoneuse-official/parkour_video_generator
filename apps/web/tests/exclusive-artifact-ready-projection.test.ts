import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, it } from "node:test";

import { NextRequest } from "next/server";

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-exclusive-ready-artifact-"));
const rendersDir = path.join(root, "renders");
const databasePath = path.join(root, "history", "render-artifacts.sqlite");
const contractDigest = "a".repeat(64);
const environment = process.env as Record<string, string | undefined>;
const originalEnvironment = {
  NODE_ENV: environment.NODE_ENV,
  GENERATED_DIR: environment.GENERATED_DIR,
  RENDER_ARTIFACT_DB_PATH: environment.RENDER_ARTIFACT_DB_PATH,
  WORKER_PROXY_TOKEN: environment.WORKER_PROXY_TOKEN,
  PRODUCTION_WORKER_BASE_URL: environment.PRODUCTION_WORKER_BASE_URL,
  PUBLIC_GENERATED_ORIGIN: environment.PUBLIC_GENERATED_ORIGIN,
};

environment.NODE_ENV = "production";
environment.GENERATED_DIR = root;
environment.RENDER_ARTIFACT_DB_PATH = databasePath;
environment.WORKER_PROXY_TOKEN = "exclusive-ready-artifact-secret";
environment.PUBLIC_GENERATED_ORIGIN = "https://renders.example";
delete environment.PRODUCTION_WORKER_BASE_URL;
mkdirSync(rendersDir, { recursive: true });

let store: typeof import("../lib/renderArtifactStore");
let galleryRoute: typeof import("../app/api/clients/[clientId]/renders/route");
let downloadRoute: typeof import("../app/api/clients/[clientId]/renders/download/route");
let verifySignedDownload: typeof import("../lib/signedDownload").verifySignedDownload;

const files = {
  dapitalLegacy: path.join(rendersDir, "dapital-xlsx-001-legacy.mp4"),
  dapitalCurrent: path.join(rendersDir, "dapital-xlsx-002-authoritative.mp4"),
  dapitalUnregistered: path.join(rendersDir, "dapital-xlsx-003-unregistered.mp4"),
  cluelyLegacy: path.join(rendersDir, "cluely-xlsx-001-legacy.mp4"),
  otherCompany: path.join(rendersDir, "interviewcoder-xlsx-001-current.mp4"),
  streamingOne: path.join(rendersDir, "cluely-xlsx-002-streaming.mp4"),
  streamingTwo: path.join(rendersDir, "cluely-xlsx-003-streaming.mp4"),
};

const fdDirectory = process.platform === "linux"
  ? "/proc/self/fd"
  : process.platform === "darwin"
    ? "/dev/fd"
    : null;

function openFileDescriptorCount(): number {
  assert.ok(fdDirectory, "File-descriptor lifecycle assertions require Linux or macOS.");
  return readdirSync(fdDirectory).length;
}

function artifactInput(params: {
  id: string;
  variantId: string;
  companyId: string;
  filePath: string;
  metadata?: Record<string, unknown>;
  readyToPost: boolean;
}) {
  return {
    id: params.id,
    variantId: params.variantId,
    companyId: params.companyId,
    pipeline: "exclusive" as const,
    role: "render" as const,
    groupId: `exclusive:${params.companyId}`,
    title: params.variantId,
    filePath: params.filePath,
    qaStatus: "pass" as const,
    gateScore: 92,
    gateDecision: "pass" as const,
    readyToPost: params.readyToPost,
    repairRound: 0,
    metadata: params.metadata,
  };
}

function forceLegacyReady(id: string): void {
  const sqliteModule = (process as unknown as {
    getBuiltinModule?: (name: string) => {
      DatabaseSync?: new (filename: string) => {
        prepare: (sql: string) => { run: (...params: unknown[]) => unknown };
        close: () => void;
      };
    };
  }).getBuiltinModule?.("node:sqlite");
  assert.ok(sqliteModule?.DatabaseSync);
  const database = new sqliteModule.DatabaseSync(databasePath);
  database.prepare("UPDATE render_artifacts SET ready_to_post = 1 WHERE id = ?").run(id);
  database.close();
}

function request(pathname: string): NextRequest {
  return new NextRequest(`https://app.example${pathname}`, {
    headers: {
      "X-ParkourForge-Worker-Proxy-Token": "exclusive-ready-artifact-secret",
    },
  });
}

function tarEntryNames(archive: Buffer): string[] {
  const names: string[] = [];
  let offset = 0;
  while (offset + 512 <= archive.byteLength) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const nul = header.indexOf(0);
    names.push(header.subarray(0, nul < 0 ? 100 : Math.min(nul, 100)).toString("utf8"));
    const sizeText = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
    const size = Number.parseInt(sizeText || "0", 8);
    assert.equal(Number.isSafeInteger(size) && size >= 0, true);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

before(async () => {
  for (const [filePath, bytes] of Object.entries({
    [files.dapitalLegacy]: "legacy-dapital-video",
    [files.dapitalCurrent]: "authoritative-dapital-video",
    [files.dapitalUnregistered]: "unregistered-dapital-video",
    [files.cluelyLegacy]: "legacy-cluely-video",
    [files.otherCompany]: "other-company-video",
  })) {
    writeFileSync(filePath, bytes);
  }

  store = await import("../lib/renderArtifactStore");
  galleryRoute = await import("../app/api/clients/[clientId]/renders/route");
  downloadRoute = await import("../app/api/clients/[clientId]/renders/download/route");
  ({ verifySignedDownload } = await import("../lib/signedDownload"));

  assert.throws(() => store.upsertRenderArtifact(artifactInput({
    id: "exclusive:dapital:rejected-new-ready",
    variantId: "xlsx-099-rejected-new-ready",
    companyId: "dapital",
    filePath: path.join(rendersDir, "dapital-xlsx-099-rejected-new-ready.mp4"),
    readyToPost: true,
  })), /authoritative lowercase SHA-256 contract digest/i);

  store.upsertRenderArtifact(artifactInput({
    id: "exclusive:dapital:legacy",
    variantId: "xlsx-001-legacy",
    companyId: "dapital",
    filePath: files.dapitalLegacy,
    readyToPost: false,
  }));
  forceLegacyReady("exclusive:dapital:legacy");

  store.upsertRenderArtifact(artifactInput({
    id: "exclusive:cluely:legacy",
    variantId: "xlsx-001-legacy",
    companyId: "cluely",
    filePath: files.cluelyLegacy,
    metadata: { contractDigest: "A".repeat(64) },
    readyToPost: false,
  }));
  forceLegacyReady("exclusive:cluely:legacy");

  store.upsertRenderArtifact(artifactInput({
    id: "exclusive:dapital:current",
    variantId: "xlsx-002-authoritative",
    companyId: "dapital",
    filePath: files.dapitalCurrent,
    metadata: { contractDigest },
    readyToPost: true,
  }));

  // The digest requirement is intentionally scoped to Dapital/Cluely.
  store.upsertRenderArtifact(artifactInput({
    id: "exclusive:interviewcoder:current",
    variantId: "xlsx-001-current",
    companyId: "interviewcoder",
    filePath: files.otherCompany,
    readyToPost: true,
  }));
});

after(() => {
  store.closeRenderArtifactStoreForTests();
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete environment[key];
    else environment[key] = value;
  }
});

it("excludes legacy Dapital/Cluely ready rows from every authoritative ready projection", () => {
  assert.equal(store.getRenderArtifact("exclusive:dapital:legacy")?.readyToPost, false);
  assert.equal(store.getRenderArtifact("exclusive:cluely:legacy")?.readyToPost, false);
  assert.deepEqual(store.listReadyRenderArtifactVariantIds("dapital"), [
    "xlsx-002-authoritative",
  ]);
  assert.deepEqual(
    store.listReadyRenderArtifactsForCompany("dapital").map((artifact) => artifact.variantId),
    ["xlsx-002-authoritative"],
  );
  assert.deepEqual(store.listReadyRenderArtifactVariantIds("cluely"), []);
  assert.deepEqual(store.listReadyRenderArtifactsForCompany("cluely"), []);
  assert.deepEqual(store.listReadyRenderArtifactVariantIds("interviewcoder"), [
    "xlsx-001-current",
  ]);
  assert.deepEqual(
    store.listRenderArtifacts({ readyToPost: true, limit: 20 })
      .map((artifact) => artifact.id)
      .sort(),
    ["exclusive:dapital:current", "exclusive:interviewcoder:current"],
  );
  assert.equal(store.getRenderArtifactStats().readyToPost, 2);
});

it("exposes only authoritative gallery MP4s through signed artifact URLs", async () => {
  const response = await galleryRoute.GET(
    request("/api/clients/dapital/renders"),
    { params: Promise.resolve({ clientId: "dapital" }) },
  );
  assert.equal(response.status, 200);
  const payload = await response.json() as {
    renders: Array<{ file: string; readyToPost: boolean; url: string; coverUrl: string | null }>;
  };
  assert.equal(payload.renders.length, 1);
  const [render] = payload.renders;
  assert.ok(render);
  assert.equal(render.file, path.basename(files.dapitalCurrent));
  assert.equal(render.readyToPost, true);
  assert.equal(render.coverUrl, null);
  const signedUrl = new URL(render.url);
  assert.equal(signedUrl.origin, "https://renders.example");
  assert.equal(
    signedUrl.pathname,
    "/api/library/file/artifact/exclusive%3Adapital%3Acurrent",
  );
  assert.equal(
    await verifySignedDownload(
      signedUrl.pathname,
      signedUrl.searchParams.get("expires"),
      signedUrl.searchParams.get("sig"),
    ),
    true,
  );
  assert.doesNotMatch(JSON.stringify(payload), /\/generated\/renders(?:\/|\b)/);
  assert.equal(
    payload.renders.some((candidate) => candidate.file === path.basename(files.dapitalUnregistered)),
    false,
  );
});

it("omits the legacy MP4 from no-runId ready downloads", async () => {
  const response = await downloadRoute.GET(
    request("/api/clients/dapital/renders/download?limit=200"),
    { params: Promise.resolve({ clientId: "dapital" }) },
  );
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-disposition") ?? "",
    /dapital-finished-videos-1-videos\.tar/,
  );
  const archive = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(tarEntryNames(archive), ["dapital-xlsx-002-authoritative.mp4"]);
  assert.doesNotMatch(archive.toString("latin1"), /dapital-xlsx-001-legacy\.mp4/);
});

it("requires worker proxy authentication before collecting local ready files", async () => {
  const response = await downloadRoute.GET(
    new NextRequest("https://app.example/api/clients/dapital/renders/download?limit=200"),
    { params: Promise.resolve({ clientId: "dapital" }) },
  );
  assert.equal(response.status, 403);
  assert.match(await response.text(), /valid proxy token/i);
});

it("does not open a ready download through a static symbolic link", async () => {
  const backingPath = `${files.dapitalCurrent}.symlink-backing`;
  renameSync(files.dapitalCurrent, backingPath);
  symlinkSync(backingPath, files.dapitalCurrent);
  try {
    const response = await downloadRoute.GET(
      request("/api/clients/dapital/renders/download?limit=200"),
      { params: Promise.resolve({ clientId: "dapital" }) },
    );
    assert.equal(response.status, 404);
  } finally {
    rmSync(files.dapitalCurrent, { force: true });
    renameSync(backingPath, files.dapitalCurrent);
  }
});

it("never follows a different inode installed after ready-file validation", async () => {
  const original = readFileSync(files.dapitalCurrent);
  const detachedPath = `${files.dapitalCurrent}.detached-original`;
  const replacement = Buffer.alloc(original.byteLength, 0x52);
  const response = await downloadRoute.GET(
    request("/api/clients/dapital/renders/download?limit=200"),
    { params: Promise.resolve({ clientId: "dapital" }) },
  );
  assert.equal(response.status, 200);
  const validatedIdentity = statSync(files.dapitalCurrent, { bigint: true });
  renameSync(files.dapitalCurrent, detachedPath);
  writeFileSync(files.dapitalCurrent, replacement);
  const replacementIdentity = statSync(files.dapitalCurrent, { bigint: true });
  assert.notEqual(replacementIdentity.ino, validatedIdentity.ino);

  try {
    await assert.rejects(
      response.arrayBuffer(),
      /changed while its download was being opened/i,
    );
  } finally {
    rmSync(files.dapitalCurrent, { force: true });
    renameSync(detachedPath, files.dapitalCurrent);
  }
});

it("fails closed when the opened inode is rewritten in place without changing size", async () => {
  const original = readFileSync(files.dapitalCurrent);
  const firstBytes = Buffer.alloc(2 * 1024 * 1024, 0x41);
  const replacementBytes = Buffer.alloc(firstBytes.byteLength, 0x42);
  writeFileSync(files.dapitalCurrent, firstBytes);
  const response = await downloadRoute.GET(
    request("/api/clients/dapital/renders/download?limit=200"),
    { params: Promise.resolve({ clientId: "dapital" }) },
  );
  assert.equal(response.status, 200);
  const validatedIdentity = statSync(files.dapitalCurrent, { bigint: true });
  writeFileSync(files.dapitalCurrent, replacementBytes);
  const forcedMtime = new Date(Date.now() + 2_000);
  utimesSync(files.dapitalCurrent, forcedMtime, forcedMtime);
  const rewrittenIdentity = statSync(files.dapitalCurrent, { bigint: true });
  assert.equal(rewrittenIdentity.ino, validatedIdentity.ino);
  assert.equal(rewrittenIdentity.size, validatedIdentity.size);
  assert.notEqual(rewrittenIdentity.mtimeNs, validatedIdentity.mtimeNs);

  try {
    await assert.rejects(response.arrayBuffer(), /changed (?:while|during)/i);
  } finally {
    writeFileSync(files.dapitalCurrent, original);
  }
});

it("keeps pull-driven multi-file downloads at one open descriptor and closes it on cancel", async (context) => {
  if (!fdDirectory) {
    context.skip("File-descriptor lifecycle assertions require Linux or macOS.");
    return;
  }
  const streamingBytes = Buffer.alloc(512 * 1024 + 37, 0x53);
  writeFileSync(files.streamingOne, streamingBytes);
  writeFileSync(files.streamingTwo, Buffer.alloc(streamingBytes.byteLength, 0x54));
  const streamingArtifacts = [
    artifactInput({
      id: "exclusive:cluely:streaming-1",
      variantId: "xlsx-002-streaming",
      companyId: "cluely",
      filePath: files.streamingOne,
      metadata: { contractDigest },
      readyToPost: true,
    }),
    artifactInput({
      id: "exclusive:cluely:streaming-2",
      variantId: "xlsx-003-streaming",
      companyId: "cluely",
      filePath: files.streamingTwo,
      metadata: { contractDigest },
      readyToPost: true,
    }),
  ];
  for (const artifact of streamingArtifacts) store.upsertRenderArtifact(artifact);

  try {
    // Warm Node's FileHandle machinery before taking the stable process-fd baseline.
    const warmup = await open(files.otherCompany, "r");
    await warmup.close();
    const baseline = openFileDescriptorCount();

    const idleResponse = await downloadRoute.GET(
      request("/api/clients/cluely/renders/download?limit=200"),
      { params: Promise.resolve({ clientId: "cluely" }) },
    );
    assert.equal(idleResponse.status, 200);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(
      openFileDescriptorCount(),
      baseline,
      "creating an unconsumed response must not pre-open or pre-read its files",
    );
    await idleResponse.body?.cancel("idle response test complete");
    assert.equal(openFileDescriptorCount(), baseline);

    const streamedResponse = await downloadRoute.GET(
      request("/api/clients/cluely/renders/download?limit=200"),
      { params: Promise.resolve({ clientId: "cluely" }) },
    );
    assert.equal(streamedResponse.status, 200);
    const streamedReader = streamedResponse.body!.getReader();
    let maximumOpenDescriptors = baseline;
    const streamedChunks: Uint8Array[] = [];
    while (true) {
      const result = await streamedReader.read();
      maximumOpenDescriptors = Math.max(maximumOpenDescriptors, openFileDescriptorCount());
      if (result.done) break;
      streamedChunks.push(result.value);
    }
    assert.equal(maximumOpenDescriptors, baseline + 1, "the tar stream must hold at most its current file open");
    assert.equal(openFileDescriptorCount(), baseline, "a completed stream must close its final file");
    assert.deepEqual(tarEntryNames(Buffer.concat(streamedChunks)), [
      "cluely-xlsx-002-streaming.mp4",
      "cluely-xlsx-003-streaming.mp4",
    ]);

    const cancelledResponse = await downloadRoute.GET(
      request("/api/clients/cluely/renders/download?limit=200"),
      { params: Promise.resolve({ clientId: "cluely" }) },
    );
    const cancelledReader = cancelledResponse.body!.getReader();
    while (openFileDescriptorCount() === baseline) {
      const result = await cancelledReader.read();
      assert.equal(result.done, false, "a large fixture should keep one current file open before EOF");
    }
    assert.equal(openFileDescriptorCount(), baseline + 1);
    await cancelledReader.cancel("operator cancelled");
    assert.equal(openFileDescriptorCount(), baseline, "cancel must close the current file before resolving");
  } finally {
    for (const artifact of streamingArtifacts) {
      store.upsertRenderArtifact({ ...artifact, readyToPost: false });
    }
    rmSync(files.streamingOne, { force: true });
    rmSync(files.streamingTwo, { force: true });
  }
});

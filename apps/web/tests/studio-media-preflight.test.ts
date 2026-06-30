import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

const originalGeneratedDir = process.env.GENERATED_DIR;
let generatedDir = "";

before(async () => {
  generatedDir = await mkdtemp(path.join(os.tmpdir(), "studio-media-preflight-"));
  process.env.GENERATED_DIR = generatedDir;
});

after(async () => {
  if (originalGeneratedDir === undefined) {
    delete process.env.GENERATED_DIR;
  } else {
    process.env.GENERATED_DIR = originalGeneratedDir;
  }
  if (generatedDir) {
    await rm(generatedDir, { recursive: true, force: true });
  }
});

test("studio media preflight validates local generated assets and reports missing files", async () => {
  await mkdir(path.join(generatedDir, "broll"), { recursive: true });
  await writeFile(
    path.join(generatedDir, "broll", "valid.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  );
  await writeFile(path.join(generatedDir, "broll", "bad.png"), Buffer.from("not an image"));

  const { preflightStudioMedia } = await import(`../lib/studioMediaPreflight.ts?case=${Date.now()}`);
  const result = await preflightStudioMedia([
    { lineNumber: 1, url: "/generated/broll/valid.png", mediaType: "image", title: "valid" },
    { lineNumber: 2, url: "/generated/broll/missing.png", mediaType: "image", title: "missing" },
    { lineNumber: 3, url: "/generated/broll/bad.png", mediaType: "image", title: "bad" },
  ], {
    validateLocalImage: async () => true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checked, 3);
  assert.equal(result.issues.length, 2);
  assert.match(result.issues[0]?.message ?? "", /missing/i);
  assert.match(result.issues[1]?.message ?? "", /valid image/i);
});

test("studio media preflight rejects image files that pass magic bytes but fail decoder validation", async () => {
  await mkdir(path.join(generatedDir, "broll"), { recursive: true });
  await writeFile(
    path.join(generatedDir, "broll", "corrupt.png"),
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("not actually decodable"),
    ]),
  );

  const { preflightStudioMedia } = await import(`../lib/studioMediaPreflight.ts?decode=${Date.now()}`);
  const result = await preflightStudioMedia([
    { lineNumber: 4, url: "/generated/broll/corrupt.png", mediaType: "image", title: "corrupt" },
  ], {
    validateLocalImage: async () => false,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checked, 1);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0]?.message ?? "", /cannot be decoded/i);
});

test("studio media preflight rejects GIF and video files that fail media probing", async () => {
  await mkdir(path.join(generatedDir, "broll"), { recursive: true });
  await writeFile(
    path.join(generatedDir, "broll", "bad.gif"),
    Buffer.concat([Buffer.from("GIF89a"), Buffer.from("not actually an animated image")]),
  );
  await writeFile(path.join(generatedDir, "broll", "bad.mp4"), Buffer.from("not actually a video"));

  const { preflightStudioMedia } = await import(`../lib/studioMediaPreflight.ts?probe=${Date.now()}`);
  const result = await preflightStudioMedia([
    { lineNumber: 5, url: "/generated/broll/bad.gif", mediaType: "gif", title: "bad gif" },
    { lineNumber: 6, url: "/generated/broll/bad.mp4", mediaType: "video", title: "bad video" },
  ], {
    validateLocalImage: async () => true,
    probeLocalVideo: async () => false,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checked, 2);
  assert.equal(result.issues.length, 2);
  assert.match(result.issues[0]?.message ?? "", /gif file cannot be decoded/i);
  assert.match(result.issues[1]?.message ?? "", /valid video|video file cannot be decoded/i);
});

import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import type { MainCompositionInputProps } from "../lib/types";

const originalGeneratedDir = process.env.GENERATED_DIR;
let generatedDir = "";

before(async () => {
  generatedDir = await mkdtemp(path.join(os.tmpdir(), "render-media-preflight-"));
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

function baseProps(overrides: Partial<MainCompositionInputProps> = {}): MainCompositionInputProps {
  return {
    fps: 30,
    companyId: "interviewcoder" as MainCompositionInputProps["companyId"],
    companyAssetFolder: "interviewcoder",
    background: {
      id: "generated-bg",
      path: "/generated/backgrounds/parkour.mp4",
      startSec: 0,
    },
    segments: [
      {
        id: "line-1",
        lineNumber: 1,
        text: "Bad media should not reach Remotion.",
        speaker: "Peter",
        audioUrl: "/generated/audio/line-1.mp3",
        durationInFrames: 90,
        broll: null,
        words: [],
        captionGroups: [],
      },
    ],
    ...overrides,
  };
}

const mp3Bytes = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(32)]);
const pngBytes = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32),
]);
const mp4Bytes = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from("ftypisom"),
  Buffer.alloc(32),
]);

async function writeDefaultBackground(): Promise<void> {
  await mkdir(path.join(generatedDir, "backgrounds"), { recursive: true });
  await writeFile(path.join(generatedDir, "backgrounds", "parkour.mp4"), mp4Bytes);
}

test("render media preflight accepts local audio, B-roll, cards, and background media", async () => {
  await mkdir(path.join(generatedDir, "audio"), { recursive: true });
  await mkdir(path.join(generatedDir, "broll"), { recursive: true });
  await writeFile(path.join(generatedDir, "audio", "line-1.mp3"), mp3Bytes);
  await writeFile(path.join(generatedDir, "broll", "visual.png"), pngBytes);
  await writeDefaultBackground();

  const { preflightRenderMedia } = await import(`../lib/renderMediaPreflight.ts?ok=${Date.now()}`);
  const result = await preflightRenderMedia(baseProps({
    background: {
      id: "generated-bg",
      path: "/generated/backgrounds/parkour.mp4",
      startSec: 0,
    },
    segments: [
      {
        ...baseProps().segments[0]!,
        brolls: [
          {
            url: "/generated/broll/visual.png",
            mediaType: "image",
            source: "generated",
            startFrame: 0,
            endFrame: 60,
            title: "visual",
          },
          {
            url: "card://ignored",
            mediaType: "image",
            source: "generated",
            startFrame: 60,
            endFrame: 90,
            title: "card",
          },
        ],
      },
    ],
  }), {
    probeMedia: async () => true,
    validateLocalImage: async () => true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.checked, 3);
  assert.deepEqual(result.issues, []);
});

test("render media preflight rejects variants with no render background", async () => {
  await mkdir(path.join(generatedDir, "audio"), { recursive: true });
  await writeFile(path.join(generatedDir, "audio", "line-1.mp3"), mp3Bytes);

  const { preflightRenderMedia } = await import(`../lib/renderMediaPreflight.ts?missingBackground=${Date.now()}`);
  const result = await preflightRenderMedia(baseProps({ background: null }), {
    probeMedia: async () => true,
    validateLocalImage: async () => true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checked, 2);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.kind, "background");
  assert.match(result.issues[0]?.message ?? "", /background is missing/i);
});

test("render media preflight accepts reachable remote background videos", async () => {
  await mkdir(path.join(generatedDir, "audio"), { recursive: true });
  await writeFile(path.join(generatedDir, "audio", "line-1.mp3"), mp3Bytes);

  const remoteBackgroundUrl =
    "https://example-project.supabase.co/storage/v1/object/public/minecraft_parkour_backgrounds/backgrounds/background-201.mp4";
  const { preflightRenderMedia } = await import(`../lib/renderMediaPreflight.ts?remoteOk=${Date.now()}`);
  const result = await preflightRenderMedia(baseProps({
    background: {
      id: "remote-bg",
      path: remoteBackgroundUrl,
      startSec: 0,
    },
  }), {
    probeMedia: async () => true,
    probeRemoteMedia: async (url: string, mediaKind: string) => url === remoteBackgroundUrl && mediaKind === "video",
    validateLocalImage: async () => true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.checked, 2);
  assert.deepEqual(result.issues, []);
});

test("render media preflight rejects unreachable remote background videos", async () => {
  await mkdir(path.join(generatedDir, "audio"), { recursive: true });
  await writeFile(path.join(generatedDir, "audio", "line-1.mp3"), mp3Bytes);

  const { preflightRenderMedia } = await import(`../lib/renderMediaPreflight.ts?remoteBad=${Date.now()}`);
  const result = await preflightRenderMedia(baseProps({
    background: {
      id: "remote-bg",
      path: "https://example-project.supabase.co/storage/v1/object/public/minecraft_parkour_backgrounds/missing.mp4",
      startSec: 0,
    },
  }), {
    probeMedia: async () => true,
    probeRemoteMedia: async () => false,
    validateLocalImage: async () => true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checked, 2);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.kind, "background");
  assert.match(result.issues[0]?.message ?? "", /remote background/i);
});

test("render media preflight keeps remote B-roll blocked because Remotion uses bundled static files", async () => {
  await mkdir(path.join(generatedDir, "audio"), { recursive: true });
  await writeFile(path.join(generatedDir, "audio", "line-1.mp3"), mp3Bytes);
  await writeDefaultBackground();

  const { preflightRenderMedia } = await import(`../lib/renderMediaPreflight.ts?remoteBroll=${Date.now()}`);
  const result = await preflightRenderMedia(baseProps({
    segments: [
      {
        ...baseProps().segments[0]!,
        broll: {
          url: "https://cdn.example.com/broll/proof.png",
          mediaType: "image",
          source: "generated",
          startFrame: 0,
          endFrame: 60,
          title: "remote proof",
        },
      },
    ],
  }), {
    probeMedia: async () => true,
    probeRemoteMedia: async () => true,
    validateLocalImage: async () => true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checked, 3);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.kind, "broll");
  assert.match(result.issues[0]?.message ?? "", /supported local render asset/i);
});

test("render media preflight rejects unseekable audio before Remotion render", async () => {
  await mkdir(path.join(generatedDir, "audio"), { recursive: true });
  await writeFile(path.join(generatedDir, "audio", "line-1.mp3"), mp3Bytes);
  await writeDefaultBackground();

  const { preflightRenderMedia } = await import(`../lib/renderMediaPreflight.ts?audio=${Date.now()}`);
  const result = await preflightRenderMedia(baseProps(), {
    probeMedia: async (_filePath: string, mediaKind: string) => mediaKind !== "audio",
    validateLocalImage: async () => true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checked, 2);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.kind, "audio");
  assert.match(result.issues[0]?.message ?? "", /no seekable duration/i);
});

test("render media preflight rejects corrupt B-roll image payloads", async () => {
  await mkdir(path.join(generatedDir, "audio"), { recursive: true });
  await mkdir(path.join(generatedDir, "broll"), { recursive: true });
  await writeFile(path.join(generatedDir, "audio", "line-1.mp3"), mp3Bytes);
  await writeFile(path.join(generatedDir, "broll", "corrupt.png"), pngBytes);
  await writeDefaultBackground();

  const { preflightRenderMedia } = await import(`../lib/renderMediaPreflight.ts?broll=${Date.now()}`);
  const props = baseProps({
    segments: [
      {
        ...baseProps().segments[0]!,
        broll: {
          url: "/generated/broll/corrupt.png",
          mediaType: "image",
          source: "generated",
          startFrame: 0,
          endFrame: 60,
          title: "corrupt image",
        },
      },
    ],
  });
  const result = await preflightRenderMedia(props, {
    probeMedia: async () => true,
    validateLocalImage: async () => false,
  });

  assert.equal(result.ok, false);
  assert.equal(result.checked, 3);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.kind, "broll");
  assert.equal(result.issues[0]?.lineNumber, 1);
  assert.match(result.issues[0]?.message ?? "", /cannot be decoded/i);
});

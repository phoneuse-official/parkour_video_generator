import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const originalGeneratedDir = process.env.GENERATED_DIR;
let root = "";
let integrity: typeof import("../lib/exclusiveMediaIntegrity");
let audioNames: typeof import("../lib/generatedAudio");
let variants: typeof import("../lib/variant");

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "pf-exclusive-integrity-"));
  process.env.GENERATED_DIR = root;
  await Promise.all([
    mkdir(path.join(root, "audio"), { recursive: true }),
    mkdir(path.join(root, "broll"), { recursive: true }),
    mkdir(path.join(root, "renders"), { recursive: true }),
  ]);
  [integrity, audioNames, variants] = await Promise.all([
    import(`../lib/exclusiveMediaIntegrity.ts?integrity-test=${Date.now()}`),
    import("../lib/generatedAudio"),
    import("../lib/variant"),
  ]);
});

after(async () => {
  if (originalGeneratedDir === undefined) delete process.env.GENERATED_DIR;
  else process.env.GENERATED_DIR = originalGeneratedDir;
  await rm(root, { recursive: true, force: true });
});

describe("exclusive media integrity authority", () => {
  it("binds final MP4, narration identity/bytes, generated B-roll, and props", async () => {
    const variantId = "integrity-v1";
    const scopedVariantId = variants.getCompanyScopedVariantId("dapital", variantId);
    const audioName = audioNames.generatedSegmentAudioFileName({
      scopedVariantId,
      segmentIndex: 0,
      speaker: "Peter",
      spokenText: "hello",
    });
    const audioPath = path.join(root, "audio", audioName);
    const brollName = "dapital-ai-integrity.png";
    const brollPath = path.join(root, "broll", brollName);
    const finalPath = path.join(root, "renders", `${scopedVariantId}.mp4`);
    await Promise.all([
      writeFile(audioPath, Buffer.from("audio-one")),
      writeFile(brollPath, Buffer.from("image-one")),
      writeFile(finalPath, Buffer.from("video-one")),
    ]);
    const props = {
      fps: 30 as const,
      companyId: "dapital" as const,
      companyAssetFolder: "dapital",
      background: null,
      segments: [{
        id: "l1",
        lineNumber: 1,
        text: "hello",
        speaker: "Peter",
        audioUrl: `/generated/audio/${audioName}`,
        durationInFrames: 60,
        broll: {
          url: `/generated/broll/${brollName}`,
          startFrame: 0,
          endFrame: 60,
          source: "generated" as const,
          mediaType: "image" as const,
          sopSlotType: "concept_visual" as const,
        },
        words: [],
        captionGroups: [],
      }],
    };
    const audit = await integrity.buildExclusiveMediaIntegrityAudit({
      finalPath,
      props,
      variantId,
      contractDigest: "contract-a",
    });
    assert.equal(audit.valid, true, audit.issues.join("; "));
    assert.equal(await integrity.verifyExclusiveMediaIntegrityAudit({
      expected: audit,
      finalPath,
      props,
      variantId,
      contractDigest: "contract-a",
    }), true);

    await writeFile(finalPath, Buffer.from("video-two"));
    assert.equal(await integrity.verifyExclusiveMediaIntegrityAudit({
      expected: audit,
      finalPath,
      props,
      variantId,
      contractDigest: "contract-a",
    }), false);

    await writeFile(finalPath, Buffer.from("video-one"));
    await writeFile(audioPath, Buffer.from("audio-two"));
    assert.equal(await integrity.verifyExclusiveMediaIntegrityAudit({
      expected: audit,
      finalPath,
      props,
      variantId,
      contractDigest: "contract-a",
    }), false);
  });

  it("rejects a narration filename that belongs to different text", async () => {
    const variantId = "integrity-v2";
    const scopedVariantId = variants.getCompanyScopedVariantId("dapital", variantId);
    const wrongAudioName = audioNames.generatedSegmentAudioFileName({
      scopedVariantId,
      segmentIndex: 0,
      speaker: "Peter",
      spokenText: "different words",
    });
    await writeFile(path.join(root, "audio", wrongAudioName), Buffer.from("wrong-audio"));
    const finalPath = path.join(root, "renders", `${scopedVariantId}.mp4`);
    await writeFile(finalPath, Buffer.from("video"));
    const audit = await integrity.buildExclusiveMediaIntegrityAudit({
      finalPath,
      variantId,
      contractDigest: "contract-b",
      props: {
        fps: 30,
        companyId: "dapital",
        companyAssetFolder: "dapital",
        background: null,
        segments: [{
          id: "l1",
          lineNumber: 1,
          text: "hello",
          speaker: "Peter",
          audioUrl: `/generated/audio/${wrongAudioName}`,
          durationInFrames: 30,
          broll: null,
          words: [],
          captionGroups: [],
        }],
      },
    });
    assert.equal(audit.valid, false);
    assert.match(audit.issues.join(" "), /speaker\/text identity/i);
  });
});

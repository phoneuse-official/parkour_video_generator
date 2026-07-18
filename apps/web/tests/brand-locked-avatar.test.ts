import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";

import {
  assertTransparentCharacterAsset,
  composeBrandLockedAvatar,
} from "@/lib/brandLockedAvatar";

describe("brand-locked account avatars", () => {
  it("keeps the approved foreground above a generated background", async () => {
    const background = await sharp({
      create: { width: 300, height: 180, channels: 3, background: { r: 10, g: 20, b: 210 } },
    }).png().toBuffer();
    const foreground = await sharp({
      create: { width: 120, height: 180, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    }).composite([{
      input: Buffer.from('<svg width="120" height="180"><rect x="20" y="10" width="80" height="160" fill="#ef2535"/></svg>'),
      left: 0,
      top: 0,
    }]).png().toBuffer();

    const result = await composeBrandLockedAvatar({
      background,
      foreground,
      characterKind: "peter",
      characterLabel: "Approved test Peter",
    });
    const metadata = await sharp(result.bytes).metadata();
    assert.equal(metadata.width, 1024);
    assert.equal(metadata.height, 1024);
    assert.equal(result.placement.transform, "transparent-trim-and-uniform-scale");

    const center = await sharp(result.bytes)
      .extract({ left: 512, top: 512, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer();
    assert.ok(center[0]! > 200 && center[1]! < 80 && center[2]! < 100);
    const corner = await sharp(result.bytes)
      .extract({ left: 5, top: 5, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer();
    assert.ok(corner[2]! > 180 && corner[0]! < 40);
  });

  it("fails closed for an opaque asset instead of accepting an unapproved background", async () => {
    const opaque = await sharp({
      create: { width: 20, height: 20, channels: 3, background: { r: 0, g: 0, b: 0 } },
    }).png().toBuffer();
    await assert.rejects(
      assertTransparentCharacterAsset(opaque, "Opaque Peter"),
      /approved transparent character cutout/i,
    );
  });
});

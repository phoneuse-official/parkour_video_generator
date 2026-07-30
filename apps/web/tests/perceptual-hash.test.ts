import assert from "node:assert/strict";
import { describe, it } from "node:test";

import sharp from "sharp";

import {
  DHASH_GRID_HEIGHT,
  DHASH_GRID_WIDTH,
  computeImageDHash,
  dhashFromLuma,
  hammingDistance,
  isPerceptualHashHex,
} from "@/lib/perceptualHash";
import { coverPngPathFor } from "../scripts/sweep-artifact-phash";

const HEX_16 = /^[0-9a-f]{16}$/;

function grid(fn: (row: number, col: number) => number): Buffer {
  const pixels = Buffer.alloc(DHASH_GRID_WIDTH * DHASH_GRID_HEIGHT);
  for (let row = 0; row < DHASH_GRID_HEIGHT; row += 1) {
    for (let col = 0; col < DHASH_GRID_WIDTH; col += 1) {
      pixels[row * DHASH_GRID_WIDTH + col] = fn(row, col);
    }
  }
  return pixels;
}

/** Synthesize a deterministic grayscale PNG from a pixel function. */
function synthPng(width: number, height: number, fn: (x: number, y: number) => number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) raw[y * width + x] = fn(x, y);
  }
  return sharp(raw, { raw: { width, height, channels: 1 } }).png().toBuffer();
}

/** A structured "opening frame": diagonal gradient, bright block, dark corner.
 * Structured (not a bare ramp) so re-encodes have real gradients to preserve
 * and the different/noise fixtures have real gradients to destroy. */
function scene(x: number, y: number): number {
  let value = Math.round(((x * 1.5 + y) % 256) * 0.7);
  if (x > 30 && x < 60 && y > 20 && y < 44) value = 240;
  if (x > 70 && y > 70) value = 15;
  return value;
}

describe("dhashFromLuma bit layout", () => {
  it("rejects a grid that is not 9x8", () => {
    assert.throws(() => dhashFromLuma(Buffer.alloc(64)), /expects 72 luma bytes/);
  });

  it("hashes a flat grid to all-zero bits (ties are not gradients)", () => {
    assert.equal(dhashFromLuma(grid(() => 128)), "0000000000000000");
  });

  it("hashes a strictly decreasing row ramp to all-one bits", () => {
    assert.equal(dhashFromLuma(grid((_row, col) => 200 - col * 10)), "ffffffffffffffff");
  });

  it("hashes a strictly increasing row ramp to all-zero bits", () => {
    assert.equal(dhashFromLuma(grid((_row, col) => col * 10)), "0000000000000000");
  });

  it("packs bit (row*8 + col) MSB-first per row byte", () => {
    // Only px[0][0] > px[0][1]: first comparison of row 0 = MSB of byte 0.
    assert.equal(dhashFromLuma(grid((row, col) => (row === 0 && col === 0 ? 1 : 0))), "8000000000000000");
    // Only px[7][7] > px[7][8]: last comparison of row 7 = LSB of byte 7.
    assert.equal(dhashFromLuma(grid((row, col) => (row === 7 && col === 7 ? 1 : 0))), "0000000000000001");
  });
});

describe("hammingDistance", () => {
  it("is 0 for identical hashes and 64 for complements", () => {
    assert.equal(hammingDistance("00ff00ff00ff00ff", "00ff00ff00ff00ff"), 0);
    assert.equal(hammingDistance("0000000000000000", "ffffffffffffffff"), 64);
  });

  it("counts per-nibble bit differences", () => {
    assert.equal(hammingDistance("0000000000000000", "0000000000000001"), 1);
    assert.equal(hammingDistance("8000000000000001", "0000000000000000"), 2);
    assert.equal(hammingDistance("f000000000000000", "0f00000000000000"), 8);
  });

  it("tolerates uppercase and surrounding whitespace", () => {
    assert.equal(hammingDistance(" 00FF00FF00FF00FF ", "00ff00ff00ff00ff"), 0);
  });

  it("throws on malformed hashes instead of guessing", () => {
    assert.throws(() => hammingDistance("00ff", "00ff00ff00ff00ff"), /malformed/);
    assert.throws(() => hammingDistance("00ff00ff00ff00fg", "00ff00ff00ff00ff"), /malformed/);
    assert.throws(() => hammingDistance("00ff00ff00ff00ff", ""), /malformed/);
  });
});

describe("isPerceptualHashHex", () => {
  it("accepts exactly 16 lowercase hex chars", () => {
    assert.equal(isPerceptualHashHex("00c0ffee00c0ffee"), true);
    assert.equal(isPerceptualHashHex("00C0FFEE00C0FFEE"), false);
    assert.equal(isPerceptualHashHex("00c0ffee00c0ffe"), false);
    assert.equal(isPerceptualHashHex(42), false);
    assert.equal(isPerceptualHashHex(undefined), false);
  });
});

describe("computeImageDHash on fixture images", () => {
  it("hashes identical images identically", async () => {
    const a = await computeImageDHash(await synthPng(96, 96, scene));
    const b = await computeImageDHash(await synthPng(96, 96, scene));
    assert.match(a, HEX_16);
    assert.equal(a, b);
  });

  it("keeps a lossy re-encode + downscale within the match band", async () => {
    // A platform thumbnail is exactly this: the same frame, smaller and
    // JPEG-recompressed. Measured distance is 0; <= 4 guards sharp drift.
    const base = await synthPng(96, 96, scene);
    const thumbnail = await sharp(base).resize(64, 64).jpeg({ quality: 70 }).toBuffer();
    const distance = hammingDistance(await computeImageDHash(base), await computeImageDHash(thumbnail));
    assert.ok(distance <= 4, `re-encode distance ${distance} escaped the match band`);
  });

  it("keeps a slightly shifted frame near, well under the accept threshold", async () => {
    const base = await synthPng(96, 96, scene);
    const shifted = await synthPng(96, 96, (x, y) => scene(Math.min(x + 4, 95), Math.min(y + 2, 95)));
    const distance = hammingDistance(await computeImageDHash(base), await computeImageDHash(shifted));
    assert.ok(distance <= 8, `shifted-frame distance ${distance} exceeds the near band`);
  });

  it("keeps genuinely different frames far apart", async () => {
    const base = await synthPng(96, 96, scene);
    const inverted = await synthPng(96, 96, (x, y) => 255 - scene(95 - y, x));
    const noise = await synthPng(96, 96, (x, y) => (x * 7919 + y * 104729) % 256);
    const baseHash = await computeImageDHash(base);
    const invertedDistance = hammingDistance(baseHash, await computeImageDHash(inverted));
    const noiseDistance = hammingDistance(baseHash, await computeImageDHash(noise));
    // Measured 46 and 25; the matcher accepts at <= 10 with a >= 6 margin, so
    // anything >= 16 here can never collide with the near band above.
    assert.ok(invertedDistance >= 16, `inverted distance ${invertedDistance} too close`);
    assert.ok(noiseDistance >= 16, `noise distance ${noiseDistance} too close`);
  });

  it("hashes RGB input through the same luma path", async () => {
    const grayscale = await synthPng(96, 96, scene);
    const rgb = await sharp(grayscale).toColourspace("srgb").png().toBuffer();
    const distance = hammingDistance(await computeImageDHash(grayscale), await computeImageDHash(rgb));
    assert.ok(distance <= 2, `RGB round-trip distance ${distance}`);
  });
});

describe("coverPngPathFor", () => {
  it("derives the exclusive cover path beside the render", () => {
    assert.equal(
      coverPngPathFor("/data/renders/dapital/dapital-xlsx-1035-g15-pricing-tricks.mp4"),
      "/data/renders/dapital/dapital-xlsx-1035-g15-pricing-tricks-cover.png",
    );
  });
});

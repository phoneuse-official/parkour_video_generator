/**
 * 64-bit dHash perceptual hashing (auto-attribution design §2).
 *
 * Zero new dependencies: sharp (already shipped for avatar/publishing asset
 * work) reduces any input image to a 9x8 grayscale luma grid, and the hash is
 * one gradient bit per horizontally adjacent pixel pair — 8 rows x 8
 * comparisons = 64 bits, serialized as 16 lowercase hex chars. dHash survives
 * platform thumbnail re-encoding/rescaling (it only keys on the sign of local
 * brightness gradients), which is exactly what the social-post matcher needs.
 *
 * Deliberately runtime-light (no "server-only", no GENERATED_DIR modules) so
 * the node:test suite can import it directly.
 */
import sharp from "sharp";

/** Grid is one column wider than the hash so every row yields 8 comparisons. */
export const DHASH_GRID_WIDTH = 9;
export const DHASH_GRID_HEIGHT = 8;
export const PHASH_HEX_LENGTH = 16;

const PHASH_HEX_PATTERN = /^[0-9a-f]{16}$/;

export function isPerceptualHashHex(value: unknown): value is string {
  return typeof value === "string" && PHASH_HEX_PATTERN.test(value);
}

/**
 * Pure core: 9x8 row-major luma grid -> 16-char lowercase hex.
 * Bit (row*8 + col) is 1 iff px[row][col] > px[row][col+1]; each row packs
 * MSB-first into one byte, so byte N of the hash is row N of the grid.
 */
export function dhashFromLuma(pixels: Uint8Array | Buffer): string {
  const expected = DHASH_GRID_WIDTH * DHASH_GRID_HEIGHT;
  if (pixels.length !== expected) {
    throw new Error(`dhashFromLuma expects ${expected} luma bytes, got ${pixels.length}`);
  }
  const bytes = Buffer.alloc(DHASH_GRID_HEIGHT);
  for (let row = 0; row < DHASH_GRID_HEIGHT; row += 1) {
    let packed = 0;
    for (let col = 0; col < DHASH_GRID_WIDTH - 1; col += 1) {
      const left = pixels[row * DHASH_GRID_WIDTH + col];
      const right = pixels[row * DHASH_GRID_WIDTH + col + 1];
      packed = (packed << 1) | (left > right ? 1 : 0);
    }
    bytes[row] = packed;
  }
  return bytes.toString("hex");
}

/**
 * Hash an image (file path or encoded buffer — PNG/JPEG/anything sharp reads).
 * Pipeline order matters and is part of the hash definition: grayscale FIRST,
 * then resize 9x8 with fit:"fill" (no aspect preservation — the grid must
 * always be exactly 9x8 regardless of source shape).
 */
export async function computeImageDHash(input: Buffer | string): Promise<string> {
  const { data, info } = await sharp(input)
    .grayscale()
    .resize(DHASH_GRID_WIDTH, DHASH_GRID_HEIGHT, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixelCount = DHASH_GRID_WIDTH * DHASH_GRID_HEIGHT;
  if (info.channels === 1 && data.length === pixelCount) return dhashFromLuma(data);
  // Defensive: some inputs (alpha-carrying PNGs) come back multi-channel even
  // after grayscale(); channel 0 is the luma plane either way.
  if (data.length === pixelCount * info.channels) {
    const luma = Buffer.alloc(pixelCount);
    for (let index = 0; index < pixelCount; index += 1) luma[index] = data[index * info.channels];
    return dhashFromLuma(luma);
  }
  throw new Error(
    `dHash raw extract returned ${data.length} bytes for ${info.width}x${info.height}x${info.channels}`,
  );
}

const NIBBLE_POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4] as const;

/** Bit distance between two 16-hex-char hashes (0..64). Throws on malformed
 * input — callers hold hashes that this module minted, so a bad one is a bug,
 * not a data condition. */
export function hammingDistance(hexA: string, hexB: string): number {
  const a = hexA.trim().toLowerCase();
  const b = hexB.trim().toLowerCase();
  if (!PHASH_HEX_PATTERN.test(a)) throw new Error(`hammingDistance: malformed hash ${JSON.stringify(hexA)}`);
  if (!PHASH_HEX_PATTERN.test(b)) throw new Error(`hammingDistance: malformed hash ${JSON.stringify(hexB)}`);
  let distance = 0;
  for (let index = 0; index < PHASH_HEX_LENGTH; index += 1) {
    distance += NIBBLE_POPCOUNT[parseInt(a[index], 16) ^ parseInt(b[index], 16)];
  }
  return distance;
}

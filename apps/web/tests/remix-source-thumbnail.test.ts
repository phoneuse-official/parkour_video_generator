import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const thumbnailBlock = readFileSync(
  path.join(
    repoRoot,
    "apps/web/components/create/remix-source-video-thumbnail.tsx",
  ),
  "utf8",
);

describe("automatic Remix source thumbnails", () => {
  it("uses the same-origin Next image proxy for Instagram CDN posters", () => {
    assert.match(thumbnailBlock, /<Image[\s\S]*?src=\{imageUrl\}/);
    assert.doesNotMatch(thumbnailBlock, /\bunoptimized\b/);
  });

  it("does not fall back to downloading every discovered Reel as a video", () => {
    assert.match(
      thumbnailBlock,
      /imageUrl\s*\|\|\s*video\.autoDiscovered\s*\?\s*""\s*:\s*\(?video\.previewUrl/,
    );
  });
});

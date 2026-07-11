import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const panel = readFileSync(
  path.join(repoRoot, "apps/web/components/create/remix-video-panel.tsx"),
  "utf8",
);
const thumbnailBlock = panel.slice(
  panel.indexOf("function SourceVideoThumbnail"),
  panel.indexOf("type CharacterPreviewImageProps"),
);

describe("automatic Remix source thumbnails", () => {
  it("uses the same-origin Next image proxy for Instagram CDN posters", () => {
    assert.match(thumbnailBlock, /<Image[\s\S]*?src=\{imageUrl\}/);
    assert.doesNotMatch(thumbnailBlock, /\bunoptimized\b/);
  });

  it("does not fall back to downloading every discovered Reel as a video", () => {
    assert.match(thumbnailBlock, /video\.autoDiscovered \? "" : video\.previewUrl/);
  });
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const panel = readFileSync(
  path.join(repoRoot, "apps/web/components/create/remix-video-panel.tsx"),
  "utf8",
);
const model = readFileSync(
  path.join(repoRoot, "apps/web/components/create/remix-panel-model.ts"),
  "utf8",
);
const thumbnail = readFileSync(
  path.join(
    repoRoot,
    "apps/web/components/create/remix-source-video-thumbnail.tsx",
  ),
  "utf8",
);
const dialog = readFileSync(
  path.join(
    repoRoot,
    "apps/web/components/create/source-video-preview-dialog.tsx",
  ),
  "utf8",
);

describe("Remix source video preview", () => {
  it("offers explicit thumbnail and text preview controls without nesting them in the selection label", () => {
    const sourceListBlock = panel.slice(
      panel.indexOf("{sourceVideos.map((video) =>"),
      panel.indexOf("{sourceVideos.length === 0"),
    );
    const selectionLabelBlock = sourceListBlock.slice(
      sourceListBlock.indexOf("<label"),
      sourceListBlock.indexOf("</label>") + "</label>".length,
    );

    assert.match(thumbnail, /<button[\s\S]*?onPreview\(event\.currentTarget\)/);
    assert.match(thumbnail, /<Play[\s\S]*?fill-current/);
    assert.match(sourceListBlock, /openSourcePreview\(video\.id/);
    assert.match(sourceListBlock, /t\("Preview source"\)/);
    assert.match(
      sourceListBlock,
      /<label[\s\S]*?<input[\s\S]*?type="checkbox"/,
    );
    assert.doesNotMatch(
      selectionLabelBlock,
      /RemixSourceVideoThumbnail|<button/,
    );
  });

  it("uses an accessible, mobile-sized dialog with native inline playback and visible loading/error states", () => {
    assert.match(
      model,
      /previewUrl:\s*buildBrowserVideoWorkerMediaUrl\([\s\S]*?field\(source, "previewUrl", "preview_url"\)[\s\S]*?\),/,
    );
    assert.match(dialog, /<Dialog\.Root/);
    assert.match(dialog, /<Dialog\.Title/);
    assert.match(dialog, /<Dialog\.Description/);
    assert.match(
      dialog,
      /<video[\s\S]*?controls[\s\S]*?playsInline[\s\S]*?preload="metadata"/,
    );
    assert.match(
      dialog,
      /h-dvh[\s\S]*?grid-rows-\[auto_minmax\(0,1fr\)_auto\]/,
    );
    assert.match(dialog, /relative grid min-h-0/);
    assert.match(dialog, /role="status"/);
    assert.match(dialog, /role="alert"/);
    assert.match(dialog, /Loading source video preview/);
    assert.match(dialog, /Unable to load this source preview/);
    assert.match(dialog, /Try preview again/);
    assert.match(dialog, /document\.body\.style\.overflow = "hidden"/);
    assert.match(dialog, /tabIndex=\{previewState === "ready" \? 0 : -1\}/);
    assert.match(dialog, /aria-hidden=\{previewState !== "ready"\}/);
    assert.match(
      dialog,
      /window\.setTimeout\(\(\) => setPreviewState\("error"\), 12_000\)/,
    );
    assert.match(dialog, /Open original source/);
    assert.match(dialog, /\^https\?:\\\/\\\//);
  });
});

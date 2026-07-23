import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const webRoot = path.resolve(import.meta.dirname, "..");
const renderCard = readFileSync(path.join(webRoot, "components/library/render-card.tsx"), "utf8");
const renderList = readFileSync(path.join(webRoot, "components/library/render-list.tsx"), "utf8");
const libraryRenders = readFileSync(path.join(webRoot, "lib/libraryRenders.ts"), "utf8");

describe("Library download receipt UI", () => {
  it("keeps preview and attachment URLs separate and renders authoritative receipt time", () => {
    assert.match(renderCard, /src=\{render\.href\}/);
    assert.match(renderCard, /href=\{render\.downloadHref\}/);
    assert.match(renderCard, /render\.downloadedAt/);
    assert.match(renderCard, /Downloaded \{time\} \(\{count\} times\)/);
    assert.match(libraryRenders, /downloadHref: `\$\{attachmentHref\}&download=1`/);
    assert.doesNotMatch(renderCard, /localStorage/);
  });

  it("tracks batch downloads per delivery so one download does not block the others", () => {
    // A single global boolean disabled every "Download group" button while any
    // one batch was preparing (operator: 下载一个列表时点不了下一个列表).
    assert.match(renderList, /bundlingKeys/);
    assert.match(renderList, /isBundling\(group\.id\)/);
    assert.doesNotMatch(renderList, /disabled=\{bundling\}/);
    assert.doesNotMatch(renderList, /setBundling\(/);
  });

  it("uses the full server group receipt summary before offering a repeated group download", () => {
    assert.match(libraryRenders, /listLibraryGroupRenderIdsFromAuthority/);
    assert.match(libraryRenders, /groupDownload:/);
    assert.match(renderList, /group\.groupDownload\.downloaded >= groupTotal/);
    assert.match(renderList, /This group was fully downloaded at \{time\}\. Download it again\?/);
    assert.match(renderList, /Download group again/);
  });

  it("treats a complete batch download as publication and archives it after three days", () => {
    assert.match(renderList, /PUBLISHED_RETENTION_MS = 3 \* 24 \* 60 \* 60 \* 1000/);
    assert.match(renderList, /isPublishedArchive/);
    assert.match(renderList, /Batch published \{time\}/);
    assert.doesNotMatch(renderList, /bestIds|bestOnly|toggleBest|BEST_RENDER/);
    assert.doesNotMatch(renderCard, /Mark best|best variant|onToggleBest/);
  });
});

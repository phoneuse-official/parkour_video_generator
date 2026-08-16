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

  it("removes downloaded Remix rows before rebuilding active 65-packs", () => {
    // Downloaded Remix inventory must leave Ready immediately. It is grouped
    // separately under Published, so no pickup pack mixes old and new rows.
    assert.match(renderList, /render\.pipeline !== "remix" \|\| !render\.downloadedAt/);
    assert.match(renderList, /render\.pipeline !== "remix" \|\| isRecentRemixDownload\(render\)/);
    assert.match(renderList, /Download receipts partition[\s\S]*BEFORE 65-packs are built/);
    // The non-Remix fallback still protects partially delivered authority
    // batches, and stale clients still cannot re-download receipted rows.
    assert.match(renderList, /groupPartiallyDownloaded \? \{ skipDownloaded: true \} : undefined/);
    assert.match(renderList, /Download remaining \(\{n\}\)/);
    assert.match(renderList, /Partially delivered — \{n\} still pending/);
    // Merged cards can only bundle visible rows, so their remainder must be
    // counted from those rows, not the authority-wide summary.
    assert.match(renderList, /groupIsMerged\s*\?\s*groupUndownloadedIds\.length/);
    assert.match(renderList, /groupPartiallyDownloaded && groupIsMerged \? \{ ids: groupUndownloadedIds \} : groupSelection/);
    // 409 means "state is stale", not "connection failed": resync, no red toast.
    assert.match(renderList, /response\.status === 409/);
    assert.match(renderList, /toast\.info/);
    // An old server that ignores skipDownloaded must not ship the full group.
    assert.match(renderList, /payload\.bundle\.count \?\? 0\) > expectedCount/);
    // Exclusive day cards fold every slice batch of the day into ONE delivery
    // card — otherwise each slice duplicates the day-wide summary.
    assert.match(libraryRenders, /artifact\.batchId \? exclusiveDayKey\(artifact\) : artifact\.groupId\n\s*\);\n\s*const delivery/);
  });

  it("treats a complete batch download as publication and archives it after three days", () => {
    assert.match(renderList, /PUBLISHED_RETENTION_MS = 3 \* 24 \* 60 \* 60 \* 1000/);
    assert.match(renderList, /isPublishedArchive/);
    assert.match(renderList, /Batch downloaded \{time\}/);
    assert.doesNotMatch(renderList, /bestIds|bestOnly|toggleBest|BEST_RENDER/);
    assert.doesNotMatch(renderCard, /Mark best|best variant|onToggleBest/);
  });
});

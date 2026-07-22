import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildGroups } from "@/lib/libraryGrouping";
import type { LibraryRender } from "@/lib/libraryRenders";

function render(overrides: Partial<LibraryRender> & { id: string }): LibraryRender {
  return {
    title: overrides.id,
    engine: "worker-ffmpeg",
    pipeline: "remix",
    sourceLabel: "Remix",
    groupId: "remix:job_a",
    groupTitle: "Reel A",
    href: "/preview",
    downloadHref: "/download",
    sizeBytes: 1,
    updatedAt: "2026-07-20T00:00:00.000Z",
    downloadCount: 0,
    groupDownload: { total: 0, downloaded: 0 },
    role: "variant",
    readyToPost: false,
    availability: "available",
    ...overrides,
  } as LibraryRender;
}

describe("Library grouping", () => {
  it("folds lineages re-cut from the same source into one card", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_old", groupTitle: "Reel A (old)", sourceKey: "instagram:XYZ" }),
      render({ id: "a2", groupId: "remix:job_old", groupTitle: "Reel A (old)", sourceKey: "instagram:XYZ" }),
      render({ id: "a3", groupId: "remix:job_new", groupTitle: "Reel A", sourceKey: "instagram:XYZ" }),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].renders.length, 3);
    assert.deepEqual(groups[0].groupIds.sort(), ["remix:job_new", "remix:job_old"]);
    // The lineage carrying the deliverables names the merged card.
    assert.equal(groups[0].title, "Reel A (old)");
  });

  it("keeps lineages with different sources apart", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_a", sourceKey: "instagram:AAA" }),
      render({ id: "b1", groupId: "remix:job_b", sourceKey: "instagram:BBB" }),
    ]);
    assert.equal(groups.length, 2);
  });

  it("falls back to the lineage id when a row has no source key", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_a" }),
      render({ id: "b1", groupId: "remix:job_b" }),
    ]);
    assert.equal(groups.length, 2);
    assert.deepEqual(groups.map((group) => group.groupIds).flat().sort(), ["remix:job_a", "remix:job_b"]);
  });

  it("classifies a lineage without variants as a master and sorts it last", () => {
    const groups = buildGroups([
      render({ id: "m1", groupId: "remix:job_m", role: "master", updatedAt: "2026-07-21T00:00:00.000Z" }),
      render({ id: "v1", groupId: "remix:job_v", role: "variant", updatedAt: "2026-07-19T00:00:00.000Z" }),
      render({ id: "v0", groupId: "remix:job_v", role: "master", updatedAt: "2026-07-19T00:00:00.000Z" }),
    ]);
    assert.deepEqual(groups.map((group) => group.kind), ["batch", "master"]);
    // The newer master still loses to the older deliverable batch.
    assert.equal(groups[0].groupId, "remix:job_v");
  });

  it("sums download receipts across merged lineages without double counting rows", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_old", sourceKey: "instagram:XYZ", groupDownload: { total: 70, downloaded: 70, lastDownloadedAt: "2026-07-19T00:00:00.000Z" } }),
      render({ id: "a2", groupId: "remix:job_old", sourceKey: "instagram:XYZ", groupDownload: { total: 70, downloaded: 70, lastDownloadedAt: "2026-07-19T00:00:00.000Z" } }),
      render({ id: "a3", groupId: "remix:job_new", sourceKey: "instagram:XYZ", groupDownload: { total: 5, downloaded: 2, lastDownloadedAt: "2026-07-20T00:00:00.000Z" } }),
    ]);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].groupDownload, {
      total: 75,
      downloaded: 72,
      lastDownloadedAt: "2026-07-20T00:00:00.000Z",
    });
  });

  it("never merges across pipelines even when group ids collide", () => {
    const groups = buildGroups([
      render({ id: "r1", pipeline: "remix", groupId: "batch-1" }),
      render({ id: "e1", pipeline: "exclusive", groupId: "batch-1", role: "render" }),
    ]);
    assert.equal(groups.length, 2);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildGroups, buildPublishingGroups } from "@/lib/libraryGrouping";
import type { LibraryRender } from "@/lib/libraryRenders";

function render(overrides: Partial<LibraryRender> & { id: string }): LibraryRender {
  return {
    title: overrides.id,
    engine: "worker-ffmpeg",
    pipeline: "remix",
    sourceLabel: "Remix",
    groupId: "remix:job_a",
    deliveryBatchId: overrides.deliveryBatchId ?? overrides.groupId ?? "remix:job_a",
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
  it("keeps separate delivery runs apart even when they use the same source reel", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_old", deliveryBatchId: "remix:job_old", groupTitle: "Reel A (old)", sourceKey: "instagram:XYZ" }),
      render({ id: "a2", groupId: "remix:job_old", deliveryBatchId: "remix:job_old", groupTitle: "Reel A (old)", sourceKey: "instagram:XYZ" }),
      render({ id: "a3", groupId: "remix:job_new", deliveryBatchId: "remix:job_new", groupTitle: "Reel A", sourceKey: "instagram:XYZ" }),
    ]);
    assert.equal(groups.length, 2);
    assert.deepEqual(groups.map((group) => group.deliveryBatchId).sort(), ["remix:job_new", "remix:job_old"]);
  });

  it("keeps lineages with different sources apart", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_a", deliveryBatchId: "remix:job_a", sourceKey: "instagram:AAA" }),
      render({ id: "b1", groupId: "remix:job_b", deliveryBatchId: "remix:job_b", sourceKey: "instagram:BBB" }),
    ]);
    assert.equal(groups.length, 2);
  });

  it("falls back to the lineage id when a row has no source key", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_a" }),
      render({ id: "b1", groupId: "remix:job_b", deliveryBatchId: "remix:job_b" }),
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

  it("sums download receipts inside one delivery batch without double counting rows", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_old", deliveryBatchId: "remix:job_old", sourceKey: "instagram:XYZ", groupDownload: { total: 70, downloaded: 70, lastDownloadedAt: "2026-07-19T00:00:00.000Z" } }),
      render({ id: "a2", groupId: "remix:job_old", deliveryBatchId: "remix:job_old", sourceKey: "instagram:XYZ", groupDownload: { total: 70, downloaded: 70, lastDownloadedAt: "2026-07-19T00:00:00.000Z" } }),
    ]);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].groupDownload, {
      total: 70,
      downloaded: 70,
      lastDownloadedAt: "2026-07-19T00:00:00.000Z",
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

describe("Remix publishing packs", () => {
  it("packs fungible Remix videos into stable 65-video hand-over groups", () => {
    const rows = Array.from({ length: 132 }, (_, index) => render({
      id: `video-${String(index + 1).padStart(3, "0")}`,
      groupId: `remix:job_${index % 11}`,
      deliveryBatchId: `remix:job_${index % 11}`,
      groupTitle: `Topic ${index % 11}`,
      updatedAt: new Date(Date.UTC(2026, 6, 20, 0, 0, index)).toISOString(),
    }));
    const groups = buildPublishingGroups(rows);
    assert.deepEqual(groups.map((group) => group.renders.length), [2, 65, 65]);
    assert.ok(groups.every((group) => group.rowSelection));
    assert.equal(groups.at(-1)?.renders[0]?.id, "video-065");
  });

  it("keeps original master lineage visible inside fungible publishing packs", () => {
    const groups = buildPublishingGroups([
      render({ id: "a1", parentJobId: "job_master_a", groupTitle: "Remix publishing pack", title: "Source A · variant 1" }),
      render({ id: "a2", parentJobId: "job_master_a", groupTitle: "Remix publishing pack", title: "Source A · variant 2" }),
      render({ id: "b1", parentJobId: "job_master_b", groupTitle: "Remix publishing pack", title: "Source B · variant 1" }),
    ]);
    assert.deepEqual(groups[0].sourceLineages, [
      { id: "job_master_a", title: "Source A", count: 2 },
      { id: "job_master_b", title: "Source B", count: 1 },
    ]);
  });

  it("never mixes different company Peter assets in one 65-video pack", () => {
    const rows = [
      ...Array.from({ length: 70 }, (_, index) => render({
        id: `interview-${index + 1}`,
        peterAssetId: "peter_interviewcoder",
        updatedAt: new Date(Date.UTC(2026, 6, 20, 0, 0, index)).toISOString(),
      })),
      ...Array.from({ length: 70 }, (_, index) => render({
        id: `cluely-${index + 1}`,
        peterAssetId: "peter_cluely",
        updatedAt: new Date(Date.UTC(2026, 6, 21, 0, 0, index)).toISOString(),
      })),
    ];
    const groups = buildPublishingGroups(rows);
    assert.deepEqual(
      groups.map((group) => [group.peterAssetId, group.renders.length]),
      [
        ["peter_cluely", 5],
        ["peter_cluely", 65],
        ["peter_interviewcoder", 5],
        ["peter_interviewcoder", 65],
      ],
    );
    assert.ok(groups.every((group) =>
      group.renders.every((row) => row.peterAssetId === group.peterAssetId)));
    assert.ok(groups.some((group) => group.peterAssetLabel === "Cluely Peter"));
    assert.ok(groups.some((group) => group.peterAssetLabel === "InterviewCoder Peter"));
  });

  it("appends new Remix videos to the tail without moving completed packs", () => {
    const initial = Array.from({ length: 65 }, (_, index) => render({
      id: `video-${String(index + 1).padStart(3, "0")}`,
      updatedAt: new Date(Date.UTC(2026, 6, 20, 0, 0, index)).toISOString(),
    }));
    const before = buildPublishingGroups(initial);
    const after = buildPublishingGroups([
      ...initial,
      render({ id: "video-066", updatedAt: "2026-07-21T00:00:00.000Z" }),
    ]);
    assert.deepEqual(before[0].renders.map((row) => row.id), after[1].renders.map((row) => row.id));
    assert.deepEqual(after[0].renders.map((row) => row.id), ["video-066"]);
  });

  it("computes pack receipts from exact rows instead of widening to lineages", () => {
    const groups = buildPublishingGroups([
      render({ id: "a1", groupId: "remix:job_a", downloadedAt: "2026-07-20T01:00:00.000Z" }),
      render({ id: "a2", groupId: "remix:job_a", downloadedAt: undefined }),
      render({ id: "b1", groupId: "remix:job_b", downloadedAt: "2026-07-20T02:00:00.000Z" }),
    ]);
    assert.deepEqual(groups[0].groupDownload, {
      total: 3,
      downloaded: 2,
      lastDownloadedAt: "2026-07-20T02:00:00.000Z",
    });
    assert.equal(groups[0].rowSelection, true);
  });

  it("can repack only undownloaded Remix inventory into clean pickup groups", () => {
    const rows = Array.from({ length: 131 }, (_, index) => render({
      id: `video-${String(index + 1).padStart(3, "0")}`,
      updatedAt: new Date(Date.UTC(2026, 6, 20, 0, 0, index)).toISOString(),
      ...(index < 56 ? { downloadedAt: "2026-07-21T00:00:00.000Z" } : {}),
    }));
    const pending = buildPublishingGroups(rows.filter((row) => !row.downloadedAt));
    assert.deepEqual(pending.map((group) => group.renders.length), [10, 65]);
    assert.equal(pending.flatMap((group) => group.renders).some((row) => row.downloadedAt), false);
  });

  it("leaves Exclusive grouping semantics untouched", () => {
    const groups = buildPublishingGroups([
      render({ id: "e1", pipeline: "exclusive", groupId: "exday:cluely:2026-07-20", role: "render" }),
      render({ id: "e2", pipeline: "exclusive", groupId: "exday:cluely:2026-07-20", role: "render" }),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].groupId, "exday:cluely:2026-07-20");
    assert.equal(groups[0].rowSelection, undefined);
  });
});

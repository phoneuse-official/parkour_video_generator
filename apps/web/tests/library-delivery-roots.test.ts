import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildGroups } from "@/lib/libraryGrouping";
import { deliveryRootId } from "@/lib/remixArtifactSync";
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

describe("Delivery roots", () => {
  it("keeps a run that declares no delivery root on its own batch", () => {
    assert.equal(deliveryRootId({ id: "job_new" }, "remix:job_new"), "remix:job_new");
  });

  it("lets a top-up run rejoin the delivery it is filling out", () => {
    assert.equal(
      deliveryRootId({ id: "job_topup", deliveryRootId: "remix:job_original" }, "remix:job_topup"),
      "remix:job_original",
    );
    // snake_case is what the worker actually serialises.
    assert.equal(
      deliveryRootId({ id: "job_topup", delivery_root_id: "remix:job_original" }, "remix:job_topup"),
      "remix:job_original",
    );
  });

  it("puts a top-up's videos back on the original delivery card", () => {
    const groups = buildGroups([
      // The original 2-video hand-over.
      render({ id: "a1", groupId: "remix:job_orig", deliveryBatchId: "remix:job_orig", sourceKey: "instagram:XYZ" }),
      render({ id: "a2", groupId: "remix:job_orig", deliveryBatchId: "remix:job_orig", sourceKey: "instagram:XYZ" }),
      // A later run that topped it up carries the original delivery id.
      render({ id: "a3", groupId: "remix:job_topup", deliveryBatchId: "remix:job_orig", sourceKey: "instagram:XYZ" }),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].renders.length, 3);
  });

  it("keeps a second independent delivery of the same reel on its own card", () => {
    const groups = buildGroups([
      render({ id: "a1", groupId: "remix:job_first", deliveryBatchId: "remix:job_first", sourceKey: "instagram:XYZ" }),
      // Same source reel, but a genuinely new hand-over: separate receipts,
      // separate archive state, separate download.
      render({ id: "b1", groupId: "remix:job_second", deliveryBatchId: "remix:job_second", sourceKey: "instagram:XYZ" }),
    ]);
    assert.equal(groups.length, 2);
  });
});

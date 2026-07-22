import type { LibraryPipeline, LibraryRender } from "@/lib/libraryRenders";
import { compactVideoTitle } from "@/lib/videoTitles";

export type RenderGroup = {
  id: string;
  deliveryBatchId: string;
  groupId: string;
  /** Every lineage folded into this card; more than one after a re-import. */
  groupIds: string[];
  pipeline: LibraryPipeline;
  /** "batch" ships to the client; "master" is a single un-varied cut. */
  kind: "batch" | "master";
  title: string;
  batchLabel?: string;
  renders: LibraryRender[];
  latestAt: string;
  groupDownload: LibraryRender["groupDownload"];
  /** Poster for the card, taken from a representative video in the batch. */
  coverUrl?: string | null;
  /** Longest clip in the batch, so the card can show a realistic length. */
  durationSec?: number;
};

// A card is one concrete delivery batch. The source reel is useful metadata,
// but a later re-run of that reel is a different delivery and must not merge.
export function groupKey(render: LibraryRender): string {
  return `${render.pipeline}:${render.deliveryBatchId || render.groupId}`;
}

export function buildGroups(renders: LibraryRender[]): RenderGroup[] {
  const groups = new Map<string, RenderGroup>();
  // Download receipts are reported per lineage. A merged card must sum them,
  // and only count each lineage once however many of its rows we have loaded.
  const lineageReceipts = new Map<string, Map<string, LibraryRender["groupDownload"]>>();
  const lineageSizes = new Map<string, Map<string, number>>();
  for (const render of renders) {
    const id = groupKey(render);
    const receipts = lineageReceipts.get(id) ?? new Map();
    lineageReceipts.set(id, receipts);
    const existingReceipt = receipts.get(render.groupId);
    if (!existingReceipt || render.groupDownload.total > existingReceipt.total) {
      receipts.set(render.groupId, render.groupDownload);
    }
    const sizes = lineageSizes.get(id) ?? new Map();
    lineageSizes.set(id, sizes);
    sizes.set(render.groupId, (sizes.get(render.groupId) ?? 0) + 1);

    const group = groups.get(id);
    if (group) {
      group.renders.push(render);
      if (render.updatedAt > group.latestAt) group.latestAt = render.updatedAt;
      if (!group.groupIds.includes(render.groupId)) group.groupIds.push(render.groupId);
      group.batchLabel ??= render.groupBatchLabel;
    } else {
      groups.set(id, {
        id,
        deliveryBatchId: render.deliveryBatchId || render.groupId,
        groupId: render.groupId,
        groupIds: [render.groupId],
        pipeline: render.pipeline,
        kind: "master",
        title: compactVideoTitle(render.groupTitle, "Video batch"),
        batchLabel: render.groupBatchLabel,
        renders: [render],
        latestAt: render.updatedAt,
        groupDownload: render.groupDownload,
      });
    }
  }

  for (const group of groups.values()) {
    // The master frames the batch best when there is one; otherwise any video
    // in it will do. Batches whose posters have not been extracted yet simply
    // render without a cover rather than blocking the card.
    const covered = group.renders.filter((render) => render.coverUrl);
    group.coverUrl = (covered.find((render) => render.role === "master") ?? covered[0])?.coverUrl;
    group.durationSec = group.renders.reduce<number | undefined>(
      (longest, render) => render.durationSec && (!longest || render.durationSec > longest)
        ? render.durationSec
        : longest,
      undefined,
    );
    // Only a lineage that actually produced variants is a deliverable batch.
    // A lone master cut is working state and belongs out of the way.
    group.kind = group.renders.some((render) => render.role === "variant") ? "batch" : "master";
    const receipts = lineageReceipts.get(group.id);
    if (receipts && receipts.size > 0) {
      let total = 0;
      let downloaded = 0;
      let lastDownloadedAt: string | undefined;
      for (const receipt of receipts.values()) {
        total += receipt.total;
        downloaded += receipt.downloaded;
        if (receipt.lastDownloadedAt && (!lastDownloadedAt || receipt.lastDownloadedAt > lastDownloadedAt)) {
          lastDownloadedAt = receipt.lastDownloadedAt;
        }
      }
      group.groupDownload = { total, downloaded, ...(lastDownloadedAt ? { lastDownloadedAt } : {}) };
    }
    if (group.groupIds.length > 1) {
      // Title the merged card after the lineage that carries the deliverables,
      // not whichever re-import stub happened to be seen first.
      const sizes = lineageSizes.get(group.id);
      const dominant = sizes
        ? [...sizes.entries()].sort((left, right) => right[1] - left[1])[0]?.[0]
        : undefined;
      const titled = dominant && group.renders.find((render) => render.groupId === dominant);
      if (titled) {
        group.title = compactVideoTitle(titled.groupTitle, "Video batch");
        group.groupId = dominant;
      }
      group.renders.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    }
  }

  // Deliverable batches first — that is what a pickup run is looking for.
  return Array.from(groups.values()).sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === "batch" ? -1 : 1;
    return right.latestAt.localeCompare(left.latestAt);
  });
}

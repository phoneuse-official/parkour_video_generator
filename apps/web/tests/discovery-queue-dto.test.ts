import assert from "node:assert/strict";
import { it } from "node:test";

import { queueEntryToDto } from "@/lib/discovery/store";
import type { QueueEntry } from "@/lib/discovery/types";

it("does not expose stale cached QA as authoritative Ideas metadata", () => {
  const entry = {
    candidate: {
      id: "candidate-1",
      platform: "web",
      nativeId: "candidate-1",
      url: "https://example.com/idea",
      authorHandle: null,
      authorDisplayName: null,
      postedAt: null,
      fetchedAt: "2026-07-10T00:00:00.000Z",
      title: "Idea",
      text: "Idea",
      metrics: {
        likes: null,
        comments: null,
        shares: null,
        reposts: null,
        upvotes: null,
        upvoteRatio: null,
        views: null,
      },
      sourceContext: {},
      flags: {},
      raw: { secretProviderPayload: true },
    },
    scores: {
      engagementVelocity: 0,
      hookQuality: 0,
      topicFit: {},
      bridgeable: {},
      compositeScore: {},
      reasons: {},
    },
    statusByCompany: {},
    renderedFiles: { dapital: { "variant-1": "/tmp/variant-1.mp4" } },
    renderedMetadata: {
      dapital: {
        "variant-1": {
          renderedAt: "2026-07-10T00:00:00.000Z",
          publishScore: 90,
          readyToPost: true,
          publishNotes: ["legacy cache"],
          growthQa: {
            status: "pass",
            readyToPost: true,
            publishScore: 90,
            issues: [],
            repairActions: [],
          },
        },
      },
    },
    scoredAt: "2026-07-10T00:00:00.000Z",
    updatedAt: "2026-07-10T00:00:00.000Z",
  } as unknown as QueueEntry;

  const dto = queueEntryToDto(entry);
  const video = dto.renderedVideos?.dapital?.[0] as unknown as Record<string, unknown>;

  assert.ok(video);
  assert.equal("publishScore" in video, false);
  assert.equal("readyToPost" in video, false);
  assert.equal("publishNotes" in video, false);
  assert.equal("growthQa" in video, false);
  assert.equal("raw" in dto.candidate, false);
});

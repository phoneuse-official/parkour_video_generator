import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { transformSocialPost } from "../lib/socialTransform";

describe("social transform fast paths", () => {
  it("rewrites Create ideas locally instead of sending them through the heavy social pipeline", async () => {
    const startedAt = Date.now();
    const response = await transformSocialPost({
      companyId: "interviewcoder",
      source: "discovery",
      mode: "full",
      intensity: "aggressive",
      force: true,
      allowWeakBridge: true,
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://create/idea/123",
        canonicalUrl: null,
        authorName: "ParkourForge Create",
        authorHeadline: null,
        companyName: null,
        postText: "高效习惯",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: { sourceKind: "idea" },
      },
    });

    assert.equal(response.kind, "accepted");
    assert.equal(response.recommendedVariantId, "create-idea-fast");
    assert.equal(response.variants[0]?.script.split("\n").length, 9);
    assert.equal((response.variants[0]?.script.match(/高效习惯/g) ?? []).length >= 4, true);
    assert.doesNotMatch(response.variants[0]?.script ?? "", /coding interviews|watching your cursor/i);
    assert.equal(Date.now() - startedAt < 500, true);
  });

  it("treats the Create Idea discovery-candidate handoff as a local rewrite", async () => {
    const startedAt = Date.now();
    const response = await transformSocialPost({
      companyId: "interviewcoder",
      source: "discovery",
      mode: "full",
      intensity: "aggressive",
      force: true,
      allowWeakBridge: true,
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://create/discovery_candidate/123",
        canonicalUrl: null,
        authorName: "ParkourForge Create",
        authorHeadline: null,
        companyName: null,
        postText: "多喝水治不了疲劳，3个晨间习惯",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: { sourceKind: "discovery_candidate" },
      },
    });

    assert.equal(response.kind, "accepted");
    assert.equal(response.recommendedVariantId, "create-idea-fast");
    assert.equal(response.variants[0]?.script.split("\n").length, 9);
    assert.match(response.variants[0]?.script ?? "", /多喝水治不了疲劳/);
    assert.equal(Date.now() - startedAt < 500, true);
  });

  it("preserves scriptMode through the local Create idea rewrite path", async () => {
    const response = await transformSocialPost({
      companyId: "interviewcoder",
      source: "discovery",
      mode: "full",
      intensity: "aggressive",
      scriptMode: "tool_or_resource",
      force: true,
      allowWeakBridge: true,
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://create/idea/resource-mode",
        canonicalUrl: null,
        authorName: "ParkourForge Create",
        authorHeadline: null,
        companyName: null,
        postText: "free GitHub repo for coding interview patterns",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: { sourceKind: "idea" },
      },
    });

    assert.equal(response.kind, "accepted");
    assert.equal(response.scriptMode, "tool_or_resource");
    assert.match(response.variants[0]?.script ?? "", /GitHub repo/i);
    assert.match(response.variants[0]?.script ?? "", /resource gives information/i);
  });
});

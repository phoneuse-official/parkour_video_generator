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
    }, { createIdeaGenerator: null });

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
    }, { createIdeaGenerator: null });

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
    }, { createIdeaGenerator: null });

    assert.equal(response.kind, "accepted");
    assert.equal(response.scriptMode, "tool_or_resource");
    assert.match(response.variants[0]?.script ?? "", /GitHub repo/i);
    assert.match(response.variants[0]?.script ?? "", /resource gives information/i);
  });

  it("uses one bounded model rewrite and enforces no-ad output for Create ideas", async () => {
    let calls = 0;
    const response = await transformSocialPost({
      companyId: "interviewcoder",
      source: "discovery",
      scriptMode: "technical_explainer",
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://create/idea/no-ad",
        canonicalUrl: null,
        authorName: "ParkourForge Create",
        authorHeadline: null,
        companyName: null,
        postText: "Explain binary search. No advertisement or product promotion.",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: { sourceKind: "idea" },
      },
    }, {
      createIdeaGenerator: async ({ noAd, scriptMode }) => {
        calls += 1;
        assert.equal(noAd, true);
        assert.equal(scriptMode, "technical_explainer");
        return [
          "Stewie: Binary search works by cutting a sorted search space in half.",
          "Peter: So I cannot use it on a pile of random numbers?",
          "Stewie: Correct. The ordering tells you which half cannot contain the answer.",
          "Peter: Then I move one boundary past the midpoint?",
          "Stewie: Yes. Compare, discard one half, and repeat while the bounds still meet.",
          "Peter: What usually breaks?",
          "Stewie: Wrong boundary updates and midpoint loops create the classic bugs.",
          "Peter: So I trace low, mid, and high on a tiny example?",
          "Stewie: Exactly. That reveals the invariant before you write the final loop.",
        ].join("\n");
      },
    });
    assert.equal(calls, 1);
    assert.equal(response.kind, "accepted");
    assert.doesNotMatch(response.variants[0]?.script ?? "", /InterviewCoder|comment|discount/i);
    assert.equal(response.variants.every((variant) => variant.cta === ""), true);
    assert.equal(response.variants.every((variant) => !variant.visualBeats.includes("CTA")), true);
    assert.match(response.variants[0]?.script ?? "", /cutting a sorted search space in half/i);
  });

  it("keeps the deterministic no-ad fallback free of CTA metadata", async () => {
    const response = await transformSocialPost({
      companyId: "interviewcoder",
      source: "discovery",
      scriptMode: "technical_explainer",
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://create/idea/no-ad-fallback",
        canonicalUrl: null,
        authorName: "ParkourForge Create",
        authorHeadline: null,
        companyName: null,
        postText: "Explain binary search. No advertisement or product promotion.",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: { sourceKind: "idea" },
      },
    }, { createIdeaGenerator: null });

    assert.equal(response.kind, "accepted");
    assert.doesNotMatch(response.variants[0]?.script ?? "", /comment|dm|link|promotion|advertis|InterviewCoder/i);
    assert.equal(response.variants.every((variant) => variant.cta === ""), true);
    assert.equal(response.variants.every((variant) => !variant.visualBeats.includes("CTA")), true);
  });
});

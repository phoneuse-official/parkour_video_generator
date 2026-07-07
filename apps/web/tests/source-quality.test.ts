import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { gradeSourceQuality } from "../lib/sourceQuality";
import type { SocialSourcePost } from "../lib/types";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("source quality", () => {
  it("weak-verifies scraped Instagram posts when the public page looks unavailable", async () => {
    globalThis.fetch = async () =>
      new Response("this content is unavailable", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });

    const post: SocialSourcePost = {
      sourcePlatform: "instagram",
      sourceUrl: "https://www.instagram.com/reel/DacxDDTTYJp/",
      canonicalUrl: "https://www.instagram.com/reel/DacxDDTTYJp/",
      authorName: "Diksha Arora",
      authorHeadline: null,
      companyName: null,
      postText:
        "Google interview preparation reel with 10 avoidable mistakes candidates make before technical interviews. The caption explains resume errors, common interview questions, job interview preparation, and candidate screening. Likes: 1200. Comments: 80.",
      postDate: new Date().toISOString(),
      reactionCount: 1200,
      commentCount: 80,
      shareCount: null,
      media: [
        {
          type: "video",
          url: "https://cdninstagram.com/reel.mp4",
          thumbnailUrl: "https://cdninstagram.com/thumb.jpg",
        },
      ],
      raw: { sourceKind: "discovery_candidate" },
    };

    const result = await gradeSourceQuality(post);

    assert.notEqual(result.grade, "REJECT");
    assert.equal(result.verificationLevel, "weakVerified");
    assert.match(result.warnings.join(" "), /captured social post text/i);
  });
});

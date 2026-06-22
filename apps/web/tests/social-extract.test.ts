import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("social extraction", () => {
  it("rejects unsupported source URLs with a user-facing error", async () => {
    const { extractSocialPost } = await import("../lib/socialExtract");

    await assert.rejects(
      () => extractSocialPost("https://example.com/not-supported"),
      /LinkedIn, X\/Twitter, Reddit, GitHub, or Instagram/,
    );
  });
});

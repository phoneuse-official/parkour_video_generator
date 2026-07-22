import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compactVideoTitle } from "@/lib/videoTitles";

describe("compactVideoTitle", () => {
  it("removes social hashtags and URLs without changing the source caption", () => {
    const caption = "RAM prices are changing fast #tech #coding https://example.com/post";
    assert.equal(compactVideoTitle(caption), "RAM prices are changing fast");
    assert.equal(caption.includes("#tech"), true);
  });

  it("keeps operator-facing titles short", () => {
    const title = compactVideoTitle("A very long social caption ".repeat(10));
    assert.ok(title.length <= 72);
    assert.ok(title.endsWith("…"));
  });

  it("uses a useful fallback when a caption contains only hashtags", () => {
    assert.equal(compactVideoTitle("#viral #fyp", "Instagram Reel"), "Instagram Reel");
  });
});

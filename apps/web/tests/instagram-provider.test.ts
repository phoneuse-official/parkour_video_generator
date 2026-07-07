import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("Instagram discovery provider", () => {
  it("extracts video and preview media from Apify reel shapes", async () => {
    const { extractInstagramMediaFromApifyItem } = await import("../lib/discovery/providers/instagramProvider");

    const media = extractInstagramMediaFromApifyItem({
      video_url: "https://cdninstagram.com/reel.mp4",
      thumbnail_url: "https://cdninstagram.com/thumb.jpg",
      image_versions: {
        items: [
          {
            url: "https://cdninstagram.com/cover.jpg",
          },
        ],
      },
    });

    assert.deepEqual(media, [
      {
        url: "https://cdninstagram.com/reel.mp4",
        type: "video",
        previewUrl: "https://cdninstagram.com/thumb.jpg",
        source: "instagram",
      },
      {
        url: "https://cdninstagram.com/thumb.jpg",
        type: "image",
        previewUrl: "https://cdninstagram.com/thumb.jpg",
        source: "instagram",
      },
    ]);
  });
});

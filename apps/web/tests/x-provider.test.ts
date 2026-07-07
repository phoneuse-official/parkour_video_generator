import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("X discovery provider", () => {
  it("extracts media URLs from common Apify tweet shapes", async () => {
    const { extractXMediaFromApifyItem } = await import("../lib/discovery/providers/xProvider");

    const media = extractXMediaFromApifyItem({
      media: [
        {
          type: "photo",
          media_url_https: "https://pbs.twimg.com/media/photo.jpg",
        },
      ],
      extendedEntities: {
        media: [
          {
            type: "video",
            preview_image_url: "https://pbs.twimg.com/ext_tw_video_thumb/video.jpg",
            variants: [
              {
                content_type: "application/x-mpegURL",
                url: "https://video.twimg.com/playlist.m3u8",
              },
              {
                content_type: "video/mp4",
                url: "https://video.twimg.com/video-720.mp4",
              },
            ],
          },
        ],
      },
    });

    assert.ok(media);
    assert.deepEqual(
      media.map((item) => ({ url: item.url, type: item.type, previewUrl: item.previewUrl })),
      [
        {
          url: "https://pbs.twimg.com/media/photo.jpg",
          type: "image",
          previewUrl: "https://pbs.twimg.com/media/photo.jpg",
        },
        {
          url: "https://pbs.twimg.com/ext_tw_video_thumb/video.jpg",
          type: "video",
          previewUrl: "https://pbs.twimg.com/ext_tw_video_thumb/video.jpg",
        },
        {
          url: "https://video.twimg.com/playlist.m3u8",
          type: "video",
          previewUrl: undefined,
        },
        {
          url: "https://video.twimg.com/video-720.mp4",
          type: "video",
          previewUrl: undefined,
        },
      ],
    );
  });
});

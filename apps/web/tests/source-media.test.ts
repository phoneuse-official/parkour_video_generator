import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  normalizeSourceMedia,
  sourceMediaToSocialMedia,
} from "../lib/sourceMedia";

describe("source media normalization", () => {
  it("keeps valid scraped media and removes unsafe or duplicate URLs", () => {
    const media = normalizeSourceMedia([
      {
        type: "video",
        url: "https://video.twimg.com/video.mp4",
        previewUrl: "https://pbs.twimg.com/thumb.jpg",
        source: "x",
      },
      {
        type: "photo",
        url: "https://pbs.twimg.com/photo.jpg",
        thumbnailUrl: "https://pbs.twimg.com/photo-thumb.jpg",
      },
      {
        type: "video",
        url: "https://video.twimg.com/video.mp4",
      },
      {
        type: "image",
        url: "javascript:alert(1)",
      },
    ]);

    assert.deepEqual(media, [
      {
        type: "video",
        url: "https://video.twimg.com/video.mp4",
        previewUrl: "https://pbs.twimg.com/thumb.jpg",
        source: "x",
      },
      {
        type: "unknown",
        url: "https://pbs.twimg.com/photo.jpg",
        previewUrl: "https://pbs.twimg.com/photo-thumb.jpg",
        source: null,
      },
    ]);
  });

  it("maps scraped media into social post media instead of dropping it", () => {
    assert.deepEqual(
      sourceMediaToSocialMedia([
        {
          type: "image",
          url: "https://pbs.twimg.com/photo.jpg",
          previewUrl: "https://pbs.twimg.com/photo-thumb.jpg",
        },
      ]),
      [
        {
          type: "image",
          url: "https://pbs.twimg.com/photo.jpg",
          thumbnailUrl: "https://pbs.twimg.com/photo-thumb.jpg",
        },
      ],
    );
  });
});

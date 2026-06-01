import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isRemoteBackgroundPath, pickCachedBackgroundFallback } from "../lib/backgroundCacheFallback";

describe("background cache fallback", () => {
  it("does not keep a missing generated background path when cached videos exist", () => {
    const fallback = pickCachedBackgroundFallback({
      requested: {
        id: "background-203",
        path: "/generated/backgrounds/background-203.mp4",
        startSec: 62,
      },
      cachedFiles: [
        "background-018.mp4",
        "background-020.mp4",
        "background-043.mp4",
      ],
      backgroundVideos: [
        {
          id: "background-203",
          path: "/generated/backgrounds/background-203.mp4",
          durationSec: 120,
        },
      ],
      qualityById: {
        "background-020": 100,
        "background-043": 80,
        "background-018": 60,
      },
    });

    assert.ok(fallback);
    assert.notEqual(fallback.id, "background-203");
    assert.match(fallback.path, /^\/generated\/backgrounds\/background-(018|020|043)\.mp4$/);
    assert.equal(fallback.path.endsWith(`${fallback.id}.mp4`), true);
    assert.equal(fallback.startSec >= 0, true);
  });

  it("recognizes Supabase public URLs as remote background paths", () => {
    assert.equal(
      isRemoteBackgroundPath(
        "https://example-project.supabase.co/storage/v1/object/public/minecraft_parkour_backgrounds/backgrounds/background-201.mp4",
      ),
      true,
    );
    assert.equal(isRemoteBackgroundPath("/generated/backgrounds/background-201.mp4"), false);
  });
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  isRasterImageMimeType,
  parseProbeDimensions,
  validateLocalImageFile,
} from "../lib/localImageDecode";

test("local image decode helpers parse probe dimensions", () => {
  assert.deepEqual(parseProbeDimensions("1080,1920\n"), {
    width: 1080,
    height: 1920,
  });
  assert.equal(parseProbeDimensions("0,1920\n"), null);
  assert.equal(parseProbeDimensions("not image metadata"), null);
});

test("local image decode helpers identify raster image mime types", () => {
  assert.equal(isRasterImageMimeType("image/png"), true);
  assert.equal(isRasterImageMimeType("image/jpeg; charset=binary"), true);
  assert.equal(isRasterImageMimeType("image/webp"), true);
  assert.equal(isRasterImageMimeType("image/gif"), true);
  assert.equal(isRasterImageMimeType("image/svg+xml"), false);
  assert.equal(isRasterImageMimeType("video/mp4"), false);
});

test("local image decode helpers map probe failures to cache decisions", async () => {
  const ok = await validateLocalImageFile("/tmp/ok.png", {
    execFile: async () => ({
      stdout: "640,360\n",
      stderr: "",
    }),
  });
  assert.equal(ok, true);

  const bad = await validateLocalImageFile("/tmp/bad.png", {
    execFile: async () => ({
      stdout: "0,360\n",
      stderr: "",
    }),
  });
  assert.equal(bad, false);

  const missingTool = await validateLocalImageFile("/tmp/ok.png", {
    execFile: async () => {
      const error = new Error("missing ffprobe") as NodeJS.ErrnoException;
      error.code = "ENOENT";
      throw error;
    },
  });
  assert.equal(missingTool, null);
});

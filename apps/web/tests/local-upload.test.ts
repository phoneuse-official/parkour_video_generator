import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { cacheLocalSourceUpload, LocalUploadError } from "../lib/localUpload";

describe("local upload fallback", () => {
  it("caches an uploaded source video and returns worker-compatible metadata", async () => {
    const uploadsDir = await mkdtemp(path.join(tmpdir(), "parkourforge-local-upload-"));

    try {
      const body = await cacheLocalSourceUpload(
        new File(["fake mp4 bytes"], "Clip Name.MP4", { type: "video/mp4" }),
        {
          uploadsDir,
          ffprobeDuration: async (filePath) => {
            assert.match(filePath, /\.partial$/);
            return 12.2;
          },
        },
      );
      const entries = await readdir(uploadsDir);
      const uploadedName = entries[0] ?? "";
      const source = body.sourceVideos[0];

      assert.equal(entries.length, 1);
      assert.match(uploadedName, /^upload_[a-f0-9]{8}\.mp4$/);
      assert.equal(await readFile(path.join(uploadsDir, uploadedName), "utf8"), "fake mp4 bytes");
      assert.equal(source.title, "Clip Name");
      assert.equal(source.durationLabel, "00:12");
      assert.equal(source.sourceRef, `upload:${uploadedName}`);
      assert.equal(source.previewUrl, `/api/uploads/${uploadedName}`);
    } finally {
      await rm(uploadsDir, { recursive: true, force: true });
    }
  });

  it("rejects unsupported local upload file types", async () => {
    await assert.rejects(
      () =>
        cacheLocalSourceUpload(
          new File(["fake"], "clip.txt", { type: "text/plain" }),
          { ffprobeDuration: async () => 10 },
        ),
      (error) => {
        assert.ok(error instanceof LocalUploadError);
        assert.equal(error.status, 400);
        assert.match(error.message, /MP4, MOV, M4V, or WEBM/);
        return true;
      },
    );
  });

  it("cleans up local upload files when ffprobe rejects the video", async () => {
    const uploadsDir = await mkdtemp(path.join(tmpdir(), "parkourforge-local-upload-invalid-"));

    try {
      await assert.rejects(
        () =>
          cacheLocalSourceUpload(
            new File(["not a video"], "clip.mp4", { type: "video/mp4" }),
            {
              uploadsDir,
              ffprobeDuration: async () => {
                throw new Error("ffprobe failed");
              },
            },
          ),
        (error) => {
          assert.ok(error instanceof LocalUploadError);
          assert.equal(error.status, 400);
          assert.match(error.message, /valid source video/);
          return true;
        },
      );
      assert.deepEqual(await readdir(uploadsDir), []);
    } finally {
      await rm(uploadsDir, { recursive: true, force: true });
    }
  });

  it("returns JSON errors from the local upload route", async () => {
    const form = new FormData();
    form.append("file", new File(["fake"], "clip.txt", { type: "text/plain" }));
    const route = await import(`../app/api/local-upload/route.ts?json=${Date.now()}`);

    const response = await route.POST(
      new Request("http://127.0.0.1:3000/api/local-upload", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
        },
        body: form,
      }),
    );
    const body = (await response.json()) as { error?: string };

    assert.equal(response.status, 400);
    assert.match(body.error ?? "", /MP4, MOV, M4V, or WEBM/);
  });

  it("blocks local upload route access from non-loopback hosts", async () => {
    const route = await import(`../app/api/local-upload/route.ts?remote=${Date.now()}`);

    const response = await route.POST(
      new Request("https://parkourforge.example/api/local-upload", {
        method: "POST",
        headers: { host: "parkourforge.example" },
      }),
    );
    const body = (await response.json()) as { error?: string };

    assert.equal(response.status, 403);
    assert.match(body.error ?? "", /local host/i);
  });
});

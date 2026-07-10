import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("generated file route supports byte ranges for seekable media", async () => {
  const generatedDir = await mkdtemp(path.join(os.tmpdir(), "generated-file-route-"));
  const originalGeneratedDir = process.env.GENERATED_DIR;
  process.env.GENERATED_DIR = generatedDir;

  try {
    await mkdir(path.join(generatedDir, "audio"), { recursive: true });
    await writeFile(path.join(generatedDir, "audio", "sample.mp3"), Buffer.from("0123456789"));
    await mkdir(path.join(generatedDir, "history", "remix-artifacts"), { recursive: true });
    await writeFile(
      path.join(generatedDir, "history", "remix-artifacts", "private.mp4"),
      Buffer.from("private authority bytes"),
    );
    const route = await import(`../app/generated/[...path]/route.ts?range=${Date.now()}`);

    const privateHistory = await route.GET(
      new Request("http://localhost/generated/history/remix-artifacts/private.mp4"),
      { params: Promise.resolve({ path: ["history", "remix-artifacts", "private.mp4"] }) },
    );
    assert.equal(privateHistory.status, 404);

    const full = await route.GET(
      new Request("http://localhost/generated/audio/sample.mp3"),
      { params: Promise.resolve({ path: ["audio", "sample.mp3"] }) },
    );
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("Accept-Ranges"), "bytes");
    assert.equal(full.headers.get("Content-Length"), "10");

    const partial = await route.GET(
      new Request("http://localhost/generated/audio/sample.mp3", {
        headers: { Range: "bytes=2-5" },
      }),
      { params: Promise.resolve({ path: ["audio", "sample.mp3"] }) },
    );
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("Accept-Ranges"), "bytes");
    assert.equal(partial.headers.get("Content-Range"), "bytes 2-5/10");
    assert.equal(partial.headers.get("Content-Length"), "4");
    assert.equal(await partial.text(), "2345");

    const suffix = await route.GET(
      new Request("http://localhost/generated/audio/sample.mp3", {
        headers: { Range: "bytes=-3" },
      }),
      { params: Promise.resolve({ path: ["audio", "sample.mp3"] }) },
    );
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get("Content-Range"), "bytes 7-9/10");
    assert.equal(await suffix.text(), "789");

    const invalid = await route.GET(
      new Request("http://localhost/generated/audio/sample.mp3", {
        headers: { Range: "bytes=99-120" },
      }),
      { params: Promise.resolve({ path: ["audio", "sample.mp3"] }) },
    );
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("Content-Range"), "bytes */10");
  } finally {
    if (originalGeneratedDir === undefined) {
      delete process.env.GENERATED_DIR;
    } else {
      process.env.GENERATED_DIR = originalGeneratedDir;
    }
    await rm(generatedDir, { recursive: true, force: true });
  }
  });

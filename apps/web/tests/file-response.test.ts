import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { mp4FileResponse } from "@/lib/fileResponse";

test("mp4FileResponse implements suffix ranges and rejects invalid ranges", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "parkourforge-range-"));
  const filePath = path.join(root, "sample.mp4");
  await writeFile(filePath, Buffer.from("0123456789"));
  try {
    const suffix = await mp4FileResponse(filePath, new Request("http://localhost/video", {
      headers: { Range: "bytes=-3" },
    }));
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get("content-range"), "bytes 7-9/10");
    assert.equal(suffix.headers.get("content-length"), "3");
    assert.equal(await suffix.text(), "789");

    const oversizedSuffix = await mp4FileResponse(filePath, new Request("http://localhost/video", {
      headers: { Range: "bytes=-99" },
    }));
    assert.equal(oversizedSuffix.status, 206);
    assert.equal(oversizedSuffix.headers.get("content-range"), "bytes 0-9/10");
    assert.equal(await oversizedSuffix.text(), "0123456789");

    for (const value of ["bytes=", "bytes=-0", "bytes=99-120", "bytes=7-2", "bytes=0-1,4-5"]) {
      const invalid = await mp4FileResponse(filePath, new Request("http://localhost/video", {
        headers: { Range: value },
      }));
      assert.equal(invalid.status, 416, value);
      assert.equal(invalid.headers.get("content-range"), "bytes */10", value);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

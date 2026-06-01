import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildVideoWorkerUrl } from "../lib/videoWorkerApi";

describe("video worker API URLs", () => {
  it("uses the same-origin worker proxy for browser download URLs", () => {
    const url = buildVideoWorkerUrl("/api/jobs/job_78c8a14a/download", {
      isBrowser: true,
      publicBase: "http://localhost:8789",
      download: true,
    });

    assert.equal(url, "/api/worker/jobs/job_78c8a14a/download?download=1");
  });
});

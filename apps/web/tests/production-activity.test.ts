import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatActivityRows } from "../components/production/recent-activity";

describe("production recent activity", () => {
  it("shows the newest production events first with readable timestamps", () => {
    const rows = formatActivityRows([
      {
        timestamp: "2026-05-30T06:25:00.108Z",
        stage: "scan",
        message: "Scanning fresh candidates",
      },
      {
        timestamp: "2026-05-30T06:28:44.183Z",
        stage: "skip",
        message: "No ready-to-render script passed quality gate",
        progress: 0.25,
      },
      {
        timestamp: "2026-05-30T06:29:44.183Z",
        stage: "upload",
        message: "variant-a finished. readyToPost=true. SOP: fail - product 42%, CTA DSA, 1 issue",
      },
    ]);

    assert.equal(rows.length, 3);
    assert.equal(rows[0].stage, "upload");
    assert.equal(rows[0].sopLabel, "SOP fail");
    assert.equal(rows[1].stage, "skip");
    assert.equal(rows[1].message, "No ready-to-render script passed quality gate");
    assert.equal(rows[1].progressLabel, "25%");
    assert.match(rows[1].timeLabel, /06:28/);
    assert.equal(rows[2].stage, "scan");
  });

  it("returns an empty list when the job has no events yet", () => {
    assert.deepEqual(formatActivityRows(undefined), []);
  });
});

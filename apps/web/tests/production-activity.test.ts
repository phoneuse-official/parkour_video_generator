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
    ]);

    assert.equal(rows.length, 2);
    assert.equal(rows[0].stage, "skip");
    assert.equal(rows[0].message, "No ready-to-render script passed quality gate");
    assert.equal(rows[0].progressLabel, "25%");
    assert.match(rows[0].timeLabel, /06:28/);
    assert.equal(rows[1].stage, "scan");
  });

  it("returns an empty list when the job has no events yet", () => {
    assert.deepEqual(formatActivityRows(undefined), []);
  });
});

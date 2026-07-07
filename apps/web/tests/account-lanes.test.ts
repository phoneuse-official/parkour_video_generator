import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_DAILY_GROWTH_VIDEO_TARGET,
  buildAccountLanes,
  buildDailyGrowthAssignments,
} from "../config/accountLanes";

describe("growth account lanes", () => {
  it("builds one lane per active company phone slot and platform", () => {
    const lanes = buildAccountLanes();

    assert.equal(lanes.length, 3 * 60 * 3);
    assert.deepEqual(
      lanes.slice(0, 3).map((lane) => lane.laneId),
      [
        "interviewcoder:phone-01:tiktok",
        "interviewcoder:phone-01:instagram",
        "interviewcoder:phone-01:youtube",
      ],
    );
  });

  it("assigns the Daily210 growth target across lane rotation", () => {
    const assignments = buildDailyGrowthAssignments();

    assert.equal(assignments.length, DEFAULT_DAILY_GROWTH_VIDEO_TARGET);
    assert.equal(assignments[0]?.sequence, 1);
    assert.equal(assignments.at(-1)?.sequence, DEFAULT_DAILY_GROWTH_VIDEO_TARGET);
    assert.equal(new Set(assignments.map((assignment) => assignment.laneId)).size, 210);
  });
});

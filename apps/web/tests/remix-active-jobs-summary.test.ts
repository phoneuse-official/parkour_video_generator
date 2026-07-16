import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activeWorkloadCompletionPercent } from "../components/create/remix-active-jobs-summary-model";

describe("active workload summary", () => {
  it("weights aggregate progress by jobs instead of giving every folder equal weight", () => {
    assert.equal(
      activeWorkloadCompletionPercent([
        { jobs: [{ progress: 0 }, { progress: 50 }, { progress: 100 }] },
        { jobs: [{ progress: 100 }] },
      ]),
      63,
    );
  });

  it("clamps malformed progress and handles an empty workload", () => {
    assert.equal(
      activeWorkloadCompletionPercent([
        { jobs: [{ progress: -20 }, { progress: 140 }] },
      ]),
      50,
    );
    assert.equal(activeWorkloadCompletionPercent([]), 0);
  });
});

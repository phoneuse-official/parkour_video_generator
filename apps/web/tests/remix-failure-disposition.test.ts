import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  groupIsResolvedFailureHistory,
  remixCoverageFailure,
  remixFailureDisposition,
} from "@/lib/remixFailureDisposition";
import type { Job } from "@/types";

function failedJob(errorMessage: string): Job {
  return {
    id: "job_failed",
    title: "Failed Remix",
    status: "FAILED",
    projectMode: "growth",
    parentJobId: null,
    errorMessage,
  } as unknown as Job;
}

describe("Remix failure disposition", () => {
  it("routes deterministic coverage shortfalls to manual B-roll instead of retry", () => {
    const error =
      "Source suitability preflight could not be realized by the extraction plan: only 47.243s of admitted B-roll remains; 50.000s is required.";
    const job = failedJob(error);

    assert.equal(remixFailureDisposition(job), "manual-broll");
    assert.deepEqual(remixCoverageFailure(error), {
      retainedSec: 47.243,
      requiredSec: 50,
      deficitSec: 2.757,
    });
  });

  it("keeps crop leakage actionable through the region editor", () => {
    assert.equal(
      remixFailureDisposition(
        failedJob("There is one remaining character leak near the lower edge."),
      ),
      "manual-broll",
    );
  });

  it("moves the fixed source-admissibility CLI incident to history", () => {
    const job = failedJob(
      "run_full_video_final_qa.py: error: unrecognized arguments: --source-admissibility-report /tmp/report.json",
    );
    assert.equal(remixFailureDisposition(job), "resolved-system");
    assert.equal(groupIsResolvedFailureHistory([job]), true);
  });

  it("labels permanently contaminated sources for replacement", () => {
    assert.equal(
      remixFailureDisposition(
        failedJob(
          "Source suitability preflight rejected this Remix before full extraction: A persistent creator watermark contaminates all panels.",
        ),
      ),
      "replace-source",
    );
  });
});

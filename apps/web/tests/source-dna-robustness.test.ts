import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  scoreSourceFidelity,
  sourceDnaCoverageIssues,
  type SourceDna,
} from "../lib/sourceDna";

describe("source DNA robustness", () => {
  it("does not crash if malformed source numbers reach the coverage gate", () => {
    const dna = {
      isWorkflowLike: true,
      outcomePromise: "Get more interview callbacks",
      mustKeepNumbers: [5, { value: "10" }, "30"] as unknown as string[],
      mustKeepToolGroups: [],
      workflowSteps: ["Start with the resume", "Then run the mock", "Next fix weak answers"],
      commonMistakes: [],
      ctaResource: null,
    } satisfies SourceDna;

    assert.doesNotThrow(() => sourceDnaCoverageIssues("Stewie: Use the 30 minute mock before the live screen.", dna));
    assert.doesNotThrow(() => scoreSourceFidelity("Stewie: Use the 30 minute mock before the live screen.", dna));
  });
});

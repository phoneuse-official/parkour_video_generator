import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyPerformanceFeedback } from "@/lib/discovery/scoring";
import { defaultScores } from "@/lib/discovery/store";
import type { CandidatePost } from "@/lib/discovery/types";

describe("performance feedback scoring", () => {
  it("does not influence Ideas before the ten-sample floor", () => {
    const scores = defaultScores();
    scores.compositeScore.interviewcoder = 50;
    const result = applyPerformanceFeedback({
      platform: "x",
      title: "Microsoft interview layoffs",
      text: "",
    } as CandidatePost, scores, {
      version: 1,
      generatedAt: new Date().toISOString(),
      snapshotCount: 9,
      companies: {
        interviewcoder: {
          sampleCount: 9,
          averageScore: 70,
          platformLift: { x: 1 },
          winningTerms: ["interview"],
          updatedAt: new Date().toISOString(),
        },
      },
    });
    assert.equal(result.compositeScore.interviewcoder, 50);
  });

  it("applies a bounded platform and winning-term lift after the data floor", () => {
    const scores = defaultScores();
    scores.compositeScore.interviewcoder = 50;
    const result = applyPerformanceFeedback({
      platform: "x",
      title: "Microsoft interview layoffs",
      text: "",
    } as CandidatePost, scores, {
      version: 1,
      generatedAt: new Date().toISOString(),
      snapshotCount: 20,
      companies: {
        interviewcoder: {
          sampleCount: 20,
          averageScore: 70,
          platformLift: { x: 1 },
          winningTerms: ["interview", "microsoft", "layoffs"],
          updatedAt: new Date().toISOString(),
        },
      },
    });
    assert.equal(result.compositeScore.interviewcoder, 58);
    assert.match(result.reasons.interviewcoder, /Historical publish feedback \+8.0/);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { evaluateGrowthProductionQa, growthNonAdGate } from "../lib/growthProductionQa";
import type { GenerateResponse, TwelveLabsGateReport } from "../lib/types";

const completedGate = (overrides: Partial<TwelveLabsGateReport> = {}): TwelveLabsGateReport => ({
  status: "completed",
  publishScore: 92,
  decision: "pass",
  summary: "Ready.",
  issues: [],
  checks: {
    hookClearIn2s: true,
    scriptMatchesVisuals: true,
    captionsReadable: true,
    ctaVisible: false,
    brandSafe: true,
    musicNotOverpowering: true,
    backgroundNotDistracting: true,
    looksPublishReady: true,
  },
  ...overrides,
});

const growthScript = [
  "Stewie: Quick interview rule: answer the hidden constraint first.",
  "Peter: Great, so my STAR story is too long.",
  "Stewie: Exactly. The interviewer is grading signal, not autobiography.",
  "Peter: Okay, what do I actually do with that?",
  "Stewie: Give the decision, the tradeoff, and the result.",
  "Peter: And what is the dumb version?",
  "Stewie: Starting with a five-minute backstory.",
  "Peter: Annoying. That was actually useful.",
].join("\n");

const generatePayload = (): Pick<GenerateResponse, "qualityReport" | "visualStyle"> => ({
  qualityReport: {
    brollSkipped: [],
    ttsNormalizations: [],
    captionWarnings: [],
    captionCoverage: { coveragePercent: 100, gapFrames: 0, emptyCaptionSegments: 0 },
    visualBeats: {
      planned: 4,
      resolved: 4,
      fallbackCards: 0,
      meaningfulVisualBeats: 4,
      genericCardCount: 0,
      maxVisualGapSeconds: 5,
    },
  },
});

describe("growth production QA", () => {
  it("passes final non-ad growth videos with completed TwelveLabs evidence", () => {
    const decision = evaluateGrowthProductionQa({
      companyId: "interviewcoder",
      renderQuality: "final",
      variant: { script: growthScript, caption: "Interview prep tip", viralCandidate: true },
      generatePayload: generatePayload(),
      renderPayload: { warnings: [] },
      twelveLabsGate: completedGate(),
    });
    assert.equal(decision.status, "pass");
    assert.equal(decision.readyToPost, true);
    assert.equal(decision.publishScore, 92);
  });

  it("requires a completed TwelveLabs gate before readyToPost", () => {
    const decision = evaluateGrowthProductionQa({
      companyId: "interviewcoder",
      renderQuality: "final",
      variant: { script: growthScript, viralCandidate: true },
      generatePayload: generatePayload(),
      renderPayload: { warnings: [] },
      twelveLabsGate: { status: "not_run", reason: "daily_budget_exhausted", issues: [] },
    });
    assert.equal(decision.status, "manual_review");
    assert.equal(decision.readyToPost, false);
    assert.ok(decision.repairActions.includes("manual_review"));
  });

  it("routes visual mismatch to AI evidence b-roll repair", () => {
    const decision = evaluateGrowthProductionQa({
      companyId: "interviewcoder",
      renderQuality: "final",
      variant: { script: growthScript, viralCandidate: true },
      generatePayload: generatePayload(),
      renderPayload: { warnings: [] },
      twelveLabsGate: completedGate({
        decision: "repair",
        publishScore: 82,
        issues: [
          {
            startSec: 6,
            endSec: 9,
            type: "broll_mismatch",
            severity: "medium",
            evidence: "Narration gives an interview tactic, but the panel is unrelated stock art.",
            suggestedAction: "replace_broll",
          },
        ],
      }),
    });
    assert.equal(decision.status, "repair");
    assert.equal(decision.readyToPost, false);
    assert.ok(decision.repairActions.includes("regenerate_ai_evidence_broll"));
  });

  it("blocks ad pollution in scripts, captions, and templates", () => {
    const issues = growthNonAdGate(`${growthScript}\nUse code InterviewPeter20 to sign up.`, "interviewcoder");
    assert.ok(issues.some((issue) => /ad or brand term/i.test(issue)));
  });
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { COMPANY_CONFIGS } from "../config/brand";
import { buildBrollAssetQaReport } from "../lib/brollAssetQa";
import { createExclusiveTopicScopeAuthority } from "../lib/exclusiveVisualContract";
import {
  enforceBrollQualityRepairs,
  enforceRequiredCtaPlans,
  enforceRequiredProductBridgePlans,
  enforceSourceFirstProofPlans,
} from "../lib/brollDirector";
import {
  buildSopComplianceReport,
  formatSopComplianceNotes,
  inferBrollSopSlotType,
  inferScriptLineLabel,
  isSopCtaLine,
} from "../lib/sopCompliance";
import { evaluateSopGatePolicy } from "../lib/sopGatePolicy";
import { toFrameSegments } from "../lib/toFrameSegments";
import type { GenerateResponse, PlannedSegment, RenderedSegment } from "../lib/types";

function segment(params: {
  lineNumber: number;
  speaker: string;
  text: string;
  searchQuery?: string;
  visualReason?: string;
  reuseReason?: NonNullable<PlannedSegment["brollPlan"]>["reuseReason"];
  visualType?: PlannedSegment["brollPlan"] extends infer T
    ? T extends { visualType: infer V }
      ? V
      : never
    : never;
}): PlannedSegment {
  return {
    id: `l${params.lineNumber}`,
    lineNumber: params.lineNumber,
    rawLine: `${params.speaker}: ${params.text}`,
    text: params.text,
    speaker: params.speaker,
    speakerSource: "manual",
    manualBroll: null,
    highlightPhrases: [],
    highlightSource: "none",
    brollPlan: params.visualType
      ? {
          decisionSource: "inferred",
          visualType: params.visualType,
          searchQuery: params.searchQuery ?? params.text,
          reactionQuery: "",
          generationPrompt: params.visualType === "generated" ? "A text-free concept visual." : "",
          anchorPhrase: null,
          confidence: 0.8,
          reuseReason: params.reuseReason,
          visualReason: params.visualReason ?? "Test plan.",
        }
      : null,
  };
}

function renderedSegment(params: {
  lineNumber: number;
  text: string;
  broll?: NonNullable<RenderedSegment["broll"]>;
}): RenderedSegment {
  return {
    id: `r${params.lineNumber}`,
    lineNumber: params.lineNumber,
    text: params.text,
    speaker: "Stewie",
    speakerSource: "manual",
    highlightPhrases: [],
    highlightSource: "none",
    audioUrl: "/audio.mp3",
    durationSec: 4,
    broll: params.broll ?? null,
    brolls: params.broll ? [params.broll] : [],
    words: [],
  };
}

describe("SOP compliance", () => {
  it("infers script labels from dialogue lines", () => {
    const company = COMPANY_CONFIGS.interviewcoder;

    assert.equal(
      inferScriptLineLabel(
        { text: "This GitHub repo can teach you the coding patterns recruiters keep testing.", speaker: "Stewie" },
        0,
        8,
        company,
      ),
      "hook",
    );
    assert.equal(
      inferScriptLineLabel(
        { text: "Yes, but reading the pattern is not the same as explaining it while someone watches.", speaker: "Stewie" },
        4,
        8,
        company,
      ),
      "tension",
    );
    assert.equal(
      inferScriptLineLabel(
        { text: "The tension is that normal feeds reward who posts loudest, not who caught the move earliest.", speaker: "Stewie" },
        5,
        8,
        COMPANY_CONFIGS.dapital,
      ),
      "tension",
    );
    for (const text of [
      "That problem makes my notes look settled before I verify the claim.",
      "The confusion pushes me toward a rushed choice before I check the link.",
      "That rushed decision comes from skipping the original post.",
      "That is your problem because the shortcut changes your understanding.",
      "This becomes my issue when I skip the original wording.",
      "Then confusion takes over and I trust my rushed summary.",
      "The original tone is missing after I copied that translated caption.",
      "Your notes lack the post link, so the claims blur together.",
      "That shortcut dropped the qualifier and left nothing to compare.",
      "The translation skipped a detail before I compared the pages.",
      "One detail was missing when I compared the saved versions.",
    ]) {
      assert.equal(
        inferScriptLineLabel({ text, speaker: "Peter" }, 4, 12, COMPANY_CONFIGS.dapital),
        "tension",
        text,
      );
    }
    for (const text of [
      "I dropped my phone beside the desk before opening the post.",
      "I skipped lunch while reading the saved post again.",
      "I found my lost notebook under the coffee mug.",
      "The saved post is missing a thumbnail beside the caption.",
      "The translation preserved every detail on the saved page.",
    ]) {
      assert.notEqual(
        inferScriptLineLabel({ text, speaker: "Peter" }, 4, 12, COMPANY_CONFIGS.dapital),
        "tension",
        text,
      );
    }
    for (const text of [
      "I have no problem checking the original link before making my choice.",
      "This GitHub issue links the exact fix and includes the source notes.",
      "That issue was already resolved before I opened the saved post.",
      "I use the problem checklist to organize my research notes clearly.",
    ]) {
      assert.notEqual(
        inferScriptLineLabel({ text, speaker: "Peter" }, 4, 12, COMPANY_CONFIGS.dapital),
        "tension",
        text,
      );
    }
    assert.equal(
      inferScriptLineLabel(
        { text: "Comment DSA and I will send the checklist.", speaker: "Peter" },
        7,
        8,
        company,
      ),
      "cta",
    );
    assert.notEqual(
      inferScriptLineLabel(
        { text: "Because the test is not just code. It is explaining the plan out loud.", speaker: "Stewie" },
        3,
        8,
        company,
      ),
      "cta",
    );
    assert.notEqual(
      inferScriptLineLabel(
        { text: "At least stop juggling five apps. See the move, send it, and stop switching.", speaker: "Peter" },
        6,
        10,
        COMPANY_CONFIGS.dapital,
      ),
      "cta",
    );
    assert.equal(
      inferScriptLineLabel(
        { text: "Post the wins, delete the Ls, suddenly he's a god. That's survivorship bias.", speaker: "Peter" },
        3,
        10,
        COMPANY_CONFIGS.dapital,
      ),
      "tension",
    );
  });

  it("classifies explicit audience actions without treating personal link narration as CTA copy", () => {
    const company = COMPANY_CONFIGS.dapital;
    for (const text of [
      "Comment ALPHA and I will send the checklist.",
      "Save this checklist before your next research session.",
      "Tap the link in my bio for the full research checklist.",
      "Check the link in my bio before reviewing the original post.",
      "Search Dapital to organize global market conversations before comparing context.",
      "Use ALPHA to get the market-claims checklist.",
      "Drop ALPHA below and I will send the research checklist.",
    ]) {
      assert.equal(isSopCtaLine(text, company), true, text);
      assert.equal(
        inferScriptLineLabel({ text, speaker: "Stewie" }, 11, 12, company),
        "cta",
        text,
      );
    }
    for (const text of [
      "I send the link to my notes before comparing the original wording.",
      "I get the link from my notes before checking the saved claim.",
      "I compare the link below the headline with my saved notes.",
      "I check the original link before comparing the saved post.",
      "The download failed before I could review the original source.",
      "That checklist keeps my research notes organized beside the source.",
    ]) {
      assert.equal(isSopCtaLine(text, company), false, text);
      assert.notEqual(
        inferScriptLineLabel({ text, speaker: "Stewie" }, 9, 12, company),
        "cta",
        text,
      );
    }
  });

  it("uses the shared CTA classifier when enforcing B-roll CTA cards", () => {
    const company = COMPANY_CONFIGS.dapital;
    const narration = segment({
      lineNumber: 9,
      speaker: "Stewie",
      text: "I send the link to my notes before comparing the original wording.",
      visualType: "reaction_meme",
    });
    const narrationResult = enforceRequiredCtaPlans([narration], company)[0];
    assert.equal(narrationResult?.brollPlan?.visualType, "reaction_meme");
    assert.notEqual(narrationResult?.brollPlan?.sopSlotType, "cta_card");

    const action = segment({
      lineNumber: 12,
      speaker: "Stewie",
      text: "Tap the link in my bio for the full research checklist.",
      visualType: "reaction_meme",
    });
    const actionResult = enforceRequiredCtaPlans([action], company)[0];
    assert.equal(actionResult?.brollPlan?.sopSlotType, "cta_card");
    assert.notEqual(actionResult?.brollPlan?.visualType, "reaction_meme");
  });

  it("builds a non-blocking script and B-roll compliance report", () => {
    const company = COMPANY_CONFIGS.interviewcoder;
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Stewie",
        text: "This GitHub repo can teach you the coding patterns recruiters keep testing.",
        visualType: "screenshot",
      }),
      segment({
        lineNumber: 2,
        speaker: "Peter",
        text: "Wonderful. Free homework with stars on it.",
        visualType: "reaction_meme",
      }),
      segment({
        lineNumber: 3,
        speaker: "Stewie",
        text: "The repo breaks problems into arrays, graphs, dynamic programming, and system design prep.",
        visualType: "screenshot",
      }),
      segment({
        lineNumber: 4,
        speaker: "Peter",
        text: "So it gets me unstuck before I pay another course?",
      }),
      segment({
        lineNumber: 5,
        speaker: "Stewie",
        text: "Yes, but reading the pattern is not the same as explaining it while someone watches.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 6,
        speaker: "Peter",
        text: "That is when my brain opens a blank Google Doc.",
      }),
      segment({
        lineNumber: 7,
        speaker: "Stewie",
        text: "That is where InterviewCoder helps keep the approach, edge cases, and complexity organized while you talk.",
        visualType: "company_visual",
      }),
      segment({
        lineNumber: 8,
        speaker: "Peter",
        text: "Comment DSA and I will send the repo plus the live-round checklist.",
        visualType: "generated",
      }),
    ];

    const report = buildSopComplianceReport({ plannedSegments, company });

    assert.equal(report.status, "pass");
    assert.equal(report.script.scriptMode, "tool_or_resource");
    assert.equal(report.script.productPlacementPct, 75);
    assert.equal(report.script.firstProductLineNumber, 7);
    assert.equal(report.script.ctaKeyword, "DSA");
    assert.equal(report.script.lines[0]?.label, "hook");
    assert.equal(report.script.lines[2]?.sourceRequired, true);
    assert.equal(report.broll.slots[0]?.sopSlotType, "hook_graphic");
    assert.equal(report.broll.slots.some((slot) => slot.generatedProofRisk), false);
  });

  it("warns when the same B-roll visual is reused without a reuse reason", () => {
    const company = COMPANY_CONFIGS.interviewcoder;
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "How does a load balancer keep apps alive?", visualType: "generated", searchQuery: "load balancer diagram" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "So it is not one server praying?", visualType: "reaction_meme" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "The first idea is distributing traffic across healthy servers.", visualType: "generated", searchQuery: "load balancer diagram" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "But if one server dies, the request still needs somewhere to go.", visualType: "generated", searchQuery: "failover diagram" }),
      segment({ lineNumber: 5, speaker: "Stewie", text: "That is the tension in system design interviews.", visualType: "generated", searchQuery: "interview pressure" }),
      segment({ lineNumber: 6, speaker: "Peter", text: "So InterviewCoder helps me explain the tradeoff while I talk.", visualType: "company_visual" }),
      segment({ lineNumber: 7, speaker: "Stewie", text: "Comment SYSTEM and I will send the system design checklist.", visualType: "generated", searchQuery: "comment system card" }),
      segment({ lineNumber: 8, speaker: "Peter", text: "Wonderful. Now the servers and I are both balanced.", visualType: "reaction_meme" }),
    ];

    const report = buildSopComplianceReport({ plannedSegments, company });

    assert.equal(report.script.scriptMode, "technical_explainer");
    assert.ok(report.issues.some((issue) => /reused from line 1 without a valid reuseReason/i.test(issue.message)));
  });

  it("prefers explicit script mode over inferred text mode", () => {
    const company = COMPANY_CONFIGS.interviewcoder;
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Stewie",
        text: "This GitHub repo lists every free coding interview resource.",
        visualType: "screenshot",
      }),
    ];

    const report = buildSopComplianceReport({
      plannedSegments,
      company,
      scriptMode: "soft_ad_short",
    });

    assert.equal(report.script.scriptMode, "soft_ad_short");
  });

  it("allows repeated mechanism visuals when reuseReason explains the reuse", () => {
    const company = COMPANY_CONFIGS.interviewcoder;
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "How does a load balancer keep apps alive?", visualType: "generated", searchQuery: "load balancer diagram" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "So it is not one server praying?", visualType: "reaction_meme" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "The first idea is distributing traffic across healthy servers.", visualType: "generated", searchQuery: "load balancer diagram", reuseReason: "same_mechanism_new_step" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "But if one server dies, the request still needs somewhere to go.", visualType: "generated", searchQuery: "failover diagram" }),
      segment({ lineNumber: 5, speaker: "Stewie", text: "That is the tension in system design interviews.", visualType: "generated", searchQuery: "interview pressure" }),
      segment({ lineNumber: 6, speaker: "Peter", text: "So InterviewCoder helps me explain the tradeoff while I talk.", visualType: "company_visual" }),
      segment({ lineNumber: 7, speaker: "Stewie", text: "Comment SYSTEM and I will send the system design checklist.", visualType: "generated", searchQuery: "comment system card" }),
      segment({ lineNumber: 8, speaker: "Peter", text: "Wonderful. Now the servers and I are both balanced.", visualType: "reaction_meme" }),
    ];

    const report = buildSopComplianceReport({ plannedSegments, company });

    assert.ok(!report.issues.some((issue) => /reused from line 1 without a valid reuseReason/i.test(issue.message)));
  });

  it("reports generated proof and early product risks without throwing", () => {
    const company = COMPANY_CONFIGS.levelsfyi;
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Stewie",
        text: "levels.fyi is the best way to negotiate.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 2,
        speaker: "Peter",
        text: "Salary data shows company offers are different.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 3,
        speaker: "Stewie",
        text: "Comment OFFER and I will send the offer review checklist.",
        visualType: "generated",
      }),
    ];

    const report = buildSopComplianceReport({ plannedSegments, company });

    assert.equal(report.status, "fail");
    assert.ok(report.issues.some((issue) => /product-first/i.test(issue.message)));
    assert.ok(report.issues.some((issue) => /before an inferred tension/i.test(issue.message)));
    assert.ok(report.broll.slots.some((slot) => slot.productAssetRisk));
  });

  it("allows Dapital soft-ad scripts to bridge around the midpoint after market tension", () => {
    const company = COMPANY_CONFIGS.dapital;
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "English finance Twitter finds the move first.", visualType: "reaction_meme" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "So by the time I see the same signal, I am already late.", visualType: "generated" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "That is the language arbitrage problem in trading feeds.", visualType: "generated" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "Wonderful. I am paying premium prices for yesterday's gossip.", visualType: "reaction_meme" }),
      segment({ lineNumber: 5, speaker: "Stewie", text: "The edge is finding the signal before it becomes the translated headline.", visualType: "generated" }),
      segment({ lineNumber: 6, speaker: "Peter", text: "So Dapital helps me watch the feed before the whole market catches up?", visualType: "company_visual" }),
      segment({ lineNumber: 7, speaker: "Stewie", text: "It is built around social-first trading discovery and copy-trade context.", visualType: "company_visual" }),
      segment({ lineNumber: 8, speaker: "Peter", text: "For real, that sounds less embarrassing than my current method.", visualType: "reaction_meme" }),
      segment({ lineNumber: 9, speaker: "Stewie", text: "Comment ALPHA and I will send the global-alpha watchlist.", visualType: "generated" }),
      segment({ lineNumber: 10, speaker: "Peter", text: "Bet. I would like to be late less often.", visualType: "reaction_meme" }),
    ];

    const report = buildSopComplianceReport({ plannedSegments, company, scriptMode: "soft_ad_short" });
    const qa = buildBrollAssetQaReport({ segments: [], company, sopCompliance: report });

    assert.equal(report.script.productPlacementPct, 50);
    assert.equal(report.script.status, "pass");
    assert.ok(!report.issues.some((issue) => /before an inferred tension/i.test(issue.message)));
    assert.ok(!qa.issues.some((issue) => /Dapital product bridge appears at 50%/i.test(issue.message)));
  });

  it("still blocks Dapital product bridges that arrive too early", () => {
    const company = COMPANY_CONFIGS.dapital;
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "English finance Twitter finds the move first.", visualType: "reaction_meme" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "So by the time I see the same signal, I am already late.", visualType: "generated" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "Dapital helps me watch the feed before the whole market catches up.", visualType: "company_visual" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "That was very fast.", visualType: "reaction_meme" }),
      segment({ lineNumber: 5, speaker: "Stewie", text: "The edge is finding the signal before it becomes the translated headline.", visualType: "generated" }),
      segment({ lineNumber: 6, speaker: "Peter", text: "Wonderful. I am paying premium prices for yesterday's gossip.", visualType: "reaction_meme" }),
      segment({ lineNumber: 7, speaker: "Stewie", text: "Language arbitrage is still the actual problem.", visualType: "generated" }),
      segment({ lineNumber: 8, speaker: "Peter", text: "For real, that context should have arrived earlier.", visualType: "reaction_meme" }),
      segment({ lineNumber: 9, speaker: "Stewie", text: "Comment ALPHA and I will send the global-alpha watchlist.", visualType: "generated" }),
      segment({ lineNumber: 10, speaker: "Peter", text: "Bet. I would like to be late less often.", visualType: "reaction_meme" }),
    ];

    const report = buildSopComplianceReport({ plannedSegments, company, scriptMode: "soft_ad_short" });
    const qa = buildBrollAssetQaReport({ segments: [], company, sopCompliance: report });

    assert.equal(report.script.productPlacementPct, 20);
    assert.ok(report.issues.some((issue) => /outside 45-80%/i.test(issue.message)));
    assert.ok(qa.issues.some((issue) =>
      issue.severity === "error" &&
      /Dapital product bridge appears at 20%.*expected 45%-80%/i.test(issue.message),
    ));
  });

  it("keeps a contract-approved empty Dapital AI concept non-blocking only in speed mode", () => {
    const company = COMPANY_CONFIGS.dapital;
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Stewie",
        text: "My laptop froze while a crowded market post filled the screen.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 2,
        speaker: "Peter",
        text: "The grocery receipt vanished underneath the couch cushion.",
        visualType: "generated",
      }),
    ];
    const sopCompliance = buildSopComplianceReport({ plannedSegments, company });
    const conceptSlot = sopCompliance.broll.slots.find((slot) =>
      slot.sopSlotType === "concept_visual"
    );
    assert.ok(conceptSlot);
    const qualityContract = {
      version: "golden-v1" as const,
      companyId: "dapital",
      referenceId: "speed-empty-ai",
      scriptSha256: "fixture",
      approved: true,
      errors: [],
      lines: sopCompliance.broll.slots.map((slot) => ({
        lineNumber: slot.lineNumber,
        spokenText: plannedSegments.find((item) => item.lineNumber === slot.lineNumber)?.text ?? "",
        expectation: "semantic" as const,
        slot: slot.sopSlotType === "none" ? "concept_visual" as const : slot.sopSlotType,
        visualIntent: "fixture",
        assetIds: [],
        allowAiConcept: slot.sopSlotType === "concept_visual",
      })),
    };

    const strict = buildBrollAssetQaReport({
      segments: [],
      company,
      sopCompliance,
      qualityContract,
      speedMode: false,
    });
    assert.ok(strict.issues.some((issue) =>
      issue.lineNumber === conceptSlot.lineNumber &&
      issue.severity === "error" &&
      /no attached AI-generated horizontal B-roll/i.test(issue.message)
    ));

    const speed = buildBrollAssetQaReport({
      segments: [],
      company,
      sopCompliance,
      qualityContract,
      speedMode: true,
    });
    assert.ok(speed.issues.some((issue) =>
      issue.lineNumber === conceptSlot.lineNumber &&
      issue.severity === "warning" &&
      /intentionally empty instead of attaching unrelated B-roll/i.test(issue.message)
    ));
    assert.ok(!speed.issues.some((issue) =>
      issue.lineNumber === conceptSlot.lineNumber && issue.severity === "error"
    ));
  });

  it("uses the signed contract slot instead of reclassifying final Dapital assets with SOP heuristics", () => {
    const company = COMPANY_CONFIGS.dapital;
    const text = "I scrolled up and the first version said eighteen grand, not eighty.";
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Peter",
        text: "My laptop froze while the group chat filled the screen.",
        visualType: "reaction_meme",
      }),
      segment({
        lineNumber: 2,
        speaker: "Stewie",
        text,
        visualType: "generated",
      }),
    ];
    const sopCompliance = buildSopComplianceReport({ plannedSegments, company });
    const staleSopSlot = sopCompliance.broll.slots.find((slot) => slot.lineNumber === 2);
    assert.ok(staleSopSlot);
    // Mirrors the pre-contract director report preserved in the failed
    // production props: an early heuristic promoted this line to proof, while
    // the signed current contract correctly owns it as a semantic concept.
    staleSopSlot.sopSlotType = "proof_source";
    assert.equal(
      sopCompliance.broll.slots.find((slot) => slot.lineNumber === 2)?.sopSlotType,
      "proof_source",
    );
    const qualityContract = {
      version: "golden-v1" as const,
      companyId: "dapital",
      referenceId: "contract-over-sop",
      scriptSha256: "fixture",
      approved: true,
      errors: [],
      lines: [
        {
          lineNumber: 1,
          spokenText: plannedSegments[0]!.text,
          expectation: "semantic" as const,
          slot: "hook_graphic" as const,
          visualIntent: "hook_graphic",
          assetIds: [],
          allowAiConcept: true,
        },
        {
          lineNumber: 2,
          spokenText: text,
          expectation: "semantic" as const,
          slot: "concept_visual" as const,
          visualIntent: "concept_visual",
          assetIds: [],
          allowAiConcept: true,
        },
      ],
    };
    const report = buildBrollAssetQaReport({
      segments: [renderedSegment({
        lineNumber: 2,
        text,
        broll: {
          url: "/generated/broll/market-number-confusion-motion.mp4",
          start: 0,
          end: 3,
          source: "generated",
          mediaType: "video",
          title: "AI fallback: script-specific Dapital B-roll",
        },
      })],
      company,
      sopCompliance,
      qualityContract,
      speedMode: true,
    });

    assert.equal(report.status, "pass", JSON.stringify(report.issues));
    assert.ok(!report.issues.some((issue) => /proof.source/i.test(issue.message)));
  });

  it("admits a generated Dapital news hook only with digest-valid topic authority", () => {
    const previousFlag = process.env.PARKOURFORGE_TOPIC_CARDS;
    const previousSecret = process.env.OPERATOR_AUTH_SECRET;
    process.env.PARKOURFORGE_TOPIC_CARDS = "1";
    process.env.OPERATOR_AUTH_SECRET = "topic-hook-test-secret-that-is-long-enough-2026";
    try {
      const company = COMPANY_CONFIGS.dapital;
      const scriptSha256 = "a".repeat(64);
      const topicId = "dapital-2026-08-05-02";
      const topicScopeAuthority = createExclusiveTopicScopeAuthority({
        companyId: "dapital",
        topicId,
        scriptSha256,
        factClaims: ["Ethereum researchers propose capping staking at 50% by burning validator rewards."],
      });
      assert.ok(topicScopeAuthority);
      const topicContract = {
        version: "golden-v1" as const,
        companyId: "dapital",
        referenceId: "G32",
        scriptSha256,
        approved: true,
        errors: [],
        lines: [{
          lineNumber: 1,
          spokenText: "Ethereum researchers propose capping staking at 50% by burning validator rewards.",
          expectation: "semantic" as const,
          slot: "hook_graphic" as const,
          visualIntent: "hook_graphic: Ethereum staking-cap proposal",
          assetIds: [],
          allowAiConcept: true,
        }],
        topicId,
        topicScopeAuthority,
      };
      const generatedHook = renderedSegment({
        lineNumber: 1,
        text: topicContract.lines[0].spokenText,
        broll: {
          url: "/generated/broll/dapital-ai-ba4a8bf160bfbac3.png",
          start: 0,
          end: 4,
          source: "generated",
          mediaType: "image",
          title: "AI fallback: script-specific Dapital B-roll",
          attributionSource: "openai_script_context_fallback",
        },
      });

      const authorized = buildBrollAssetQaReport({
        company,
        segments: [generatedHook],
        qualityContract: topicContract,
        speedMode: true,
      });
      assert.equal(authorized.status, "pass", JSON.stringify(authorized.issues));

      const bareTopicId = buildBrollAssetQaReport({
        company,
        segments: [generatedHook],
        qualityContract: { ...topicContract, topicScopeAuthority: undefined },
        speedMode: true,
      });
      assert.equal(bareTopicId.status, "fail");
      assert.ok(bareTopicId.issues.some((issue) => /approved hook library or hook meme pool/i.test(issue.message)));

      const evergreen = buildBrollAssetQaReport({
        company,
        segments: [generatedHook],
        qualityContract: { ...topicContract, topicId: undefined, topicScopeAuthority: undefined },
        speedMode: true,
      });
      assert.equal(evergreen.status, "fail");
    } finally {
      if (previousFlag === undefined) delete process.env.PARKOURFORGE_TOPIC_CARDS;
      else process.env.PARKOURFORGE_TOPIC_CARDS = previousFlag;
      if (previousSecret === undefined) delete process.env.OPERATOR_AUTH_SECRET;
      else process.env.OPERATOR_AUTH_SECRET = previousSecret;
    }
  });

  it("keeps a concrete pain hook authoritative even when a later line also looks tense", () => {
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "I can't remember which post said what.", visualType: "reaction_meme" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "You copied three summaries and kept the loudest wording.", visualType: "generated" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "The loudest version felt easiest to repeat.", visualType: "generated" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "Easy repetition did not answer your original question.", visualType: "generated" }),
      segment({ lineNumber: 5, speaker: "Stewie", text: "I need the versions together before I choose my wording.", visualType: "generated" }),
      segment({ lineNumber: 6, speaker: "Peter", text: "Dapital keeps market posts together while I compare what they say.", visualType: "company_visual" }),
      segment({ lineNumber: 7, speaker: "Stewie", text: "Still, I make the final judgment after reading them.", visualType: "reaction_meme" }),
      segment({ lineNumber: 8, speaker: "Peter", text: "Comment ALPHA and I will send the source checklist.", visualType: "generated" }),
    ];

    const report = buildSopComplianceReport({
      plannedSegments,
      company: COMPANY_CONFIGS.dapital,
      scriptMode: "soft_ad_short",
    });

    assert.ok(!report.issues.some((issue) => /before an inferred tension/i.test(issue.message)));
  });

  it("does not let generic market or live-scene words impersonate a pain hook", () => {
    for (const fixture of [
      {
        company: COMPANY_CONFIGS.dapital,
        hook: "I saved a market post in my notebook.",
        product: "Dapital keeps market posts together while I compare what they say.",
        cta: "Comment ALPHA and I will send the source checklist.",
      },
      {
        company: COMPANY_CONFIGS.cluely,
        hook: "I joined a live meeting with my notes open.",
        product: "Cluely keeps relevant live context organized while I answer.",
        cta: "Comment CALL and I will send the meeting checklist.",
      },
      {
        company: COMPANY_CONFIGS.dapital,
        hook: "I couldn't be happier with my notes.",
        product: "Dapital keeps market posts together while I compare what they say.",
        cta: "Comment ALPHA and I will send the source checklist.",
      },
    ]) {
      const report = buildSopComplianceReport({
        plannedSegments: [
          segment({ lineNumber: 1, speaker: "Stewie", text: fixture.hook, visualType: "reaction_meme" }),
          segment({ lineNumber: 2, speaker: "Peter", text: fixture.product, visualType: "company_visual" }),
          segment({ lineNumber: 3, speaker: "Stewie", text: "That is still the problem I need to resolve.", visualType: "generated" }),
          segment({ lineNumber: 4, speaker: "Peter", text: fixture.cta, visualType: "generated" }),
        ],
        company: fixture.company,
        scriptMode: "soft_ad_short",
      });
      assert.ok(report.issues.some((issue) => /before an inferred tension/i.test(issue.message)), fixture.hook);
    }
  });

  it("infers SOP slot type directly from a B-roll plan", () => {
    const slotType = inferBrollSopSlotType({
      plan: {
        visualType: "screenshot",
        searchQuery: "GitHub interview repo",
        reactionQuery: "",
        generationPrompt: "",
      },
      segmentText: "This GitHub repo explains the interview pattern.",
      lineIndex: 2,
      totalLines: 8,
      company: COMPANY_CONFIGS.interviewcoder,
    });

    assert.equal(slotType, "proof_source");
  });

  it("formats SOP notes without making them gate-specific", () => {
    const company = COMPANY_CONFIGS.interviewcoder;
    const report = buildSopComplianceReport({
      plannedSegments: [
        segment({
          lineNumber: 1,
          speaker: "Stewie",
          text: "This GitHub repo can teach you the coding patterns recruiters keep testing.",
          visualType: "screenshot",
        }),
        segment({
          lineNumber: 2,
          speaker: "Peter",
          text: "Wonderful. Free homework with stars on it.",
          visualType: "reaction_meme",
        }),
        segment({
          lineNumber: 3,
          speaker: "Stewie",
          text: "The repo explains arrays and graph patterns.",
          visualType: "screenshot",
        }),
        segment({
          lineNumber: 4,
          speaker: "Peter",
          text: "So it gets me unstuck before I pay another course?",
        }),
        segment({
          lineNumber: 5,
          speaker: "Stewie",
          text: "Yes, but reading the pattern is not the same as explaining it while someone watches.",
          visualType: "generated",
        }),
        segment({
          lineNumber: 6,
          speaker: "Peter",
          text: "That is when my brain opens a blank Google Doc.",
        }),
        segment({
          lineNumber: 7,
          speaker: "Stewie",
          text: "That is where InterviewCoder helps keep the approach organized while you talk.",
          visualType: "company_visual",
        }),
        segment({
          lineNumber: 8,
          speaker: "Peter",
          text: "Comment DSA and I will send the repo plus checklist.",
          visualType: "generated",
        }),
      ],
      company,
    });

    assert.deepEqual(formatSopComplianceNotes(null), []);
    assert.match(formatSopComplianceNotes(report)[0] ?? "", /^SOP: pass - product 75%, CTA DSA, /);
  });

  it("accepts discount codes as brand CTA tokens", () => {
    const company = COMPANY_CONFIGS.interviewcoder;
    const report = buildSopComplianceReport({
      plannedSegments: [
        segment({
          lineNumber: 1,
          speaker: "Peter",
          text: "You can solve alone and still freeze when the interviewer watches.",
          visualType: "generated",
        }),
        segment({
          lineNumber: 2,
          speaker: "Stewie",
          text: "The live pressure is the problem.",
        }),
        segment({
          lineNumber: 3,
          speaker: "Peter",
          text: "So knowing the answer still does not mean I can say it under pressure.",
        }),
        segment({
          lineNumber: 4,
          speaker: "Stewie",
          text: "The clock starts, the interviewer goes silent, and your structure disappears.",
        }),
        segment({
          lineNumber: 5,
          speaker: "Peter",
          text: "So InterviewCoder is the backup layer for the part where my brain goes quiet?",
          visualType: "company_visual",
        }),
        segment({
          lineNumber: 6,
          speaker: "Stewie",
          text: "Use code interviewpeter20 before your next live coding round.",
          visualType: "generated",
        }),
      ],
      company,
    });

    assert.equal(report.script.ctaKeyword, "INTERVIEWPETER20");
    assert.ok(!report.issues.some((issue) => /CTA line has no recognized/i.test(issue.message)));
  });

  it("prioritizes explicit comment keywords over words in the CTA promise", () => {
    const report = buildSopComplianceReport({
      plannedSegments: [
        segment({
          lineNumber: 1,
          speaker: "Peter",
          text: "Interview calls are easy until the follow-up gets live.",
        }),
        segment({
          lineNumber: 2,
          speaker: "Stewie",
          text: "Because pressure turns a normal answer into fog.",
        }),
        segment({
          lineNumber: 3,
          speaker: "Peter",
          text: "Cluely helps with real-time prompts while the call is happening.",
          visualType: "company_visual",
        }),
        segment({
          lineNumber: 4,
          speaker: "Stewie",
          text: "Comment DSA and I will send the call checklist.",
          visualType: "generated",
        }),
      ],
      company: COMPANY_CONFIGS.cluely,
    });

    assert.equal(report.script.ctaKeyword, "DSA");
    assert.ok(report.issues.some((issue) => /CTA keyword DSA is not in the brand playbook/i.test(issue.message)));
  });

  it("does not treat generic levels language as a levels.fyi product mention", () => {
    const report = buildSopComplianceReport({
      plannedSegments: [
        segment({
          lineNumber: 1,
          speaker: "Stewie",
          text: "Same title does not mean same level across tech companies.",
          visualType: "screenshot",
        }),
        segment({
          lineNumber: 2,
          speaker: "Peter",
          text: "So comparing titles without levels is fake confidence?",
        }),
        segment({
          lineNumber: 3,
          speaker: "Stewie",
          text: "Yes, and pressure makes that mismatch harder to challenge during negotiation.",
        }),
        segment({
          lineNumber: 4,
          speaker: "Peter",
          text: "That is how I accidentally negotiate against myself.",
        }),
        segment({
          lineNumber: 5,
          speaker: "Stewie",
          text: "levels.fyi helps benchmark level and compensation context before the conversation.",
          visualType: "company_visual",
        }),
        segment({
          lineNumber: 6,
          speaker: "Peter",
          text: "Comment LEVELS and I will send the leveling checklist.",
          visualType: "generated",
        }),
      ],
      company: COMPANY_CONFIGS.levelsfyi,
    });

    assert.equal(report.script.firstProductLineNumber, 5);
    assert.ok(!report.issues.some((issue) => /before an inferred tension/i.test(issue.message)));
  });

  it("repairs Levels.fyi generated proof plans into source-first screenshots", () => {
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Stewie",
        text: "The phrase competitive salary can hide a massive pay gap.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 2,
        speaker: "Peter",
        text: "Salary data shows the same title can mean very different compensation by company and level.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 3,
        speaker: "Stewie",
        text: "You need context before the recruiter deadline starts leaning on you.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 4,
        speaker: "Peter",
        text: "levels.fyi helps compare compensation components before I respond.",
        visualType: "company_visual",
      }),
      segment({
        lineNumber: 5,
        speaker: "Stewie",
        text: "Comment SALARY and I will send the compensation breakdown checklist.",
        visualType: "generated",
      }),
    ];

    const repaired = enforceSourceFirstProofPlans(plannedSegments, COMPANY_CONFIGS.levelsfyi);
    const proofPlan = repaired[1]?.brollPlan;

    assert.equal(proofPlan?.visualType, "screenshot");
    assert.equal(proofPlan?.sopSlotType, "proof_source");
    assert.match(proofPlan?.searchQuery ?? "", /Levels\.fyi/i);
    assert.equal(proofPlan?.generationPrompt, "");

    const report = buildSopComplianceReport({
      plannedSegments: repaired,
      company: COMPANY_CONFIGS.levelsfyi,
    });

    assert.ok(!report.issues.some((issue) => /Proof\/source slot uses generated visual/i.test(issue.message)));
  });

  it("repairs Dapital generated proof plans into source-first screenshots", () => {
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Peter",
        text: "Private-market names like SpaceX get everyone curious before they understand the access problem.",
        visualType: "company_visual",
      }),
      segment({
        lineNumber: 2,
        speaker: "Stewie",
        text: "So source first, flex later.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 3,
        speaker: "Stewie",
        text: "Dapital frames private-market curiosity inside a social-first brokerage feed, but proof still matters.",
        visualType: "company_visual",
      }),
      segment({
        lineNumber: 4,
        speaker: "Peter",
        text: "Comment PRIVATE and I will send the private-market explainer checklist.",
        visualType: "generated",
      }),
    ];

    const repaired = enforceSourceFirstProofPlans(plannedSegments, COMPANY_CONFIGS.dapital);
    const proofPlan = repaired[1]?.brollPlan;

    assert.equal(proofPlan?.visualType, "screenshot");
    assert.equal(proofPlan?.sopSlotType, "proof_source");
    assert.match(proofPlan?.searchQuery ?? "", /Dapital/i);
    assert.equal(proofPlan?.generationPrompt, "");
  });

  it("injects product bridge plans on brand mention lines", () => {
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Peter",
        text: "The English timeline sees the move too late.",
        visualType: "generated",
      }),
      segment({
        lineNumber: 2,
        speaker: "Stewie",
        text: "Dapital is built around that global trading feed idea, with performance helping rank the signal.",
        visualType: "generated",
      }),
    ];

    const repaired = enforceRequiredProductBridgePlans(plannedSegments, COMPANY_CONFIGS.dapital);
    const bridgePlan = repaired[1]?.brollPlan;

    assert.equal(bridgePlan?.sopSlotType, "product_bridge");
    assert.equal(bridgePlan?.visualType, "company_visual");
    assert.match(bridgePlan?.searchQuery ?? "", /Dapital/i);
    assert.equal(bridgePlan?.generationPrompt, "");
    assert.equal(repaired[1]?.brollPlans?.length, 2);
  });

  it("repairs CTA reaction memes into branded CTA visuals", () => {
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Peter", text: "The meeting question arrives too fast.", visualType: "generated" }),
      segment({ lineNumber: 2, speaker: "Stewie", text: "Cluely helps keep the conversation context visible while you respond.", visualType: "company_visual" }),
      segment({ lineNumber: 3, speaker: "Peter", text: "Comment MEETING and I will send the meeting response checklist.", visualType: "reaction_meme" }),
    ];

    const repaired = enforceBrollQualityRepairs(plannedSegments, COMPANY_CONFIGS.cluely, "soft_ad_short");
    const ctaPlan = repaired[2]?.brollPlan;

    assert.equal(ctaPlan?.sopSlotType, "cta_card");
    assert.equal(ctaPlan?.visualType, "company_visual");
    assert.equal(ctaPlan?.generationPrompt, "");
    assert.ok(!buildSopComplianceReport({
      plannedSegments: repaired,
      company: COMPANY_CONFIGS.cluely,
      scriptMode: "soft_ad_short",
    }).issues.some((issue) => /CTA slot should use branded CTA card/i.test(issue.message)));
  });

  it("injects a mid-video proof slot for Cluely soft ads without proof", () => {
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Peter", text: "The worst meeting question starts with quick clarification.", visualType: "generated" }),
      segment({ lineNumber: 2, speaker: "Stewie", text: "You know the project, but your answer still comes out scattered.", visualType: "generated" }),
      segment({ lineNumber: 3, speaker: "Peter", text: "So preparation is not enough when the call is live?", visualType: "generated" }),
      segment({ lineNumber: 4, speaker: "Stewie", text: "Cluely helps keep the conversation context visible while you respond.", visualType: "company_visual" }),
      segment({ lineNumber: 5, speaker: "Peter", text: "Comment MEETING and I will send the meeting response checklist.", visualType: "generated" }),
    ];

    const repaired = enforceBrollQualityRepairs(plannedSegments, COMPANY_CONFIGS.cluely, "soft_ad_short");
    const proofSlots = repaired.flatMap((item) => item.brollPlans ?? (item.brollPlan ? [item.brollPlan] : []))
      .filter((plan) => plan.sopSlotType === "proof_source");

    assert.equal(proofSlots.length, 1);
    assert.equal(proofSlots[0]?.visualType, "screenshot");
    assert.match(proofSlots[0]?.searchQuery ?? "", /Cluely/i);
  });

  it("adds reuseReason for repeated B-roll plans", () => {
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "This repo shows the pattern.", visualType: "screenshot", searchQuery: "GitHub repo screenshot" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "So the same repo explains the follow-up too?", visualType: "screenshot", searchQuery: "GitHub repo screenshot" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "InterviewCoder helps keep the follow-up organized while you talk.", visualType: "company_visual" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "Comment DSA and I will send the checklist.", visualType: "generated" }),
    ];

    const repaired = enforceBrollQualityRepairs(plannedSegments, COMPANY_CONFIGS.interviewcoder, "tool_or_resource");

    assert.equal(repaired[1]?.brollPlan?.reuseReason, "source_reinforcement");
    assert.ok(!buildSopComplianceReport({
      plannedSegments: repaired,
      company: COMPANY_CONFIGS.interviewcoder,
      scriptMode: "tool_or_resource",
    }).issues.some((issue) => /reused from line/i.test(issue.message)));
  });

  it("moves reaction memes off non-reaction lines", () => {
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "Trading creators already post ideas for free.", visualType: "reaction_meme" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "Wait, so they move volume and get paid in likes?", visualType: "reaction_meme" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "Dapital lets creators share in trading fees generated by their posts.", visualType: "company_visual" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "Comment CREATOR and I will send the checklist.", visualType: "generated" }),
    ];

    const repaired = enforceBrollQualityRepairs(plannedSegments, COMPANY_CONFIGS.dapital, "soft_ad_short");

    assert.equal(repaired[0]?.brollPlan?.sopSlotType, "concept_visual");
    assert.equal(repaired[0]?.brollPlan?.visualType, "generated");
    assert.equal(repaired[1]?.brollPlan?.visualType, "reaction_meme");
  });

  it("flags Cluely banned random meme families", () => {
    const plannedSegments = [
      segment({
        lineNumber: 1,
        speaker: "Peter",
        text: "The worst meeting question starts with quick clarification.",
        visualType: "screenshot",
      }),
      segment({
        lineNumber: 2,
        speaker: "Stewie",
        text: "That is when the whole room waits and your brain goes blank.",
        visualType: "reaction_meme",
      }),
      segment({
        lineNumber: 3,
        speaker: "Peter",
        text: "Cluely helps keep the conversation context visible while I respond.",
        visualType: "company_visual",
      }),
      segment({
        lineNumber: 4,
        speaker: "Stewie",
        text: "Comment MEETING and I will send the meeting response checklist.",
        visualType: "generated",
      }),
    ];
    plannedSegments[1]!.brollPlan!.reactionQuery = "anime streamer reaction clip";

    const report = buildSopComplianceReport({
      plannedSegments,
      company: COMPANY_CONFIGS.cluely,
    });

    assert.equal(report.status, "fail");
    assert.ok(report.issues.some((issue) => /banned visual family/i.test(issue.message)));
  });

  it("scores B-roll distribution drift without turning it into SOP issues", () => {
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "This GitHub repo can teach interview patterns.", visualType: "screenshot" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "Wait, so I do not need another course?", visualType: "reaction_meme" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "The repo shows arrays and graphs.", visualType: "screenshot" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "Wonderful. My anxiety has folders.", visualType: "reaction_meme" }),
      segment({ lineNumber: 5, speaker: "Stewie", text: "But reading patterns is not the same as explaining them live.", visualType: "reaction_meme" }),
      segment({ lineNumber: 6, speaker: "Peter", text: "That is when I freeze.", visualType: "reaction_meme" }),
      segment({ lineNumber: 7, speaker: "Stewie", text: "InterviewCoder helps keep edge cases organized while you talk.", visualType: "company_visual" }),
      segment({ lineNumber: 8, speaker: "Peter", text: "Comment DSA and I will send the checklist.", visualType: "generated" }),
    ];

    const report = buildSopComplianceReport({
      plannedSegments,
      company: COMPANY_CONFIGS.interviewcoder,
    });

    assert.equal(report.status, "pass");
    assert.ok(report.broll.distribution.score < 100);
    assert.ok(report.broll.distribution.weaknesses.some((weakness) => /Reaction meme count/i.test(weakness)));
    assert.ok(report.broll.distribution.weaknesses.some((weakness) => /reaction_meme/i.test(weakness)));
    assert.ok(!report.issues.some((issue) => /distribution|Reaction meme count/i.test(issue.message)));
  });

  it("fails attached asset QA when proof resolves to generated B-roll", () => {
    const company = COMPANY_CONFIGS.levelsfyi;
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "Competitive salary can hide a massive pay gap.", visualType: "generated" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "Salary data shows pay gaps by company and level.", visualType: "screenshot" }),
      segment({ lineNumber: 3, speaker: "Peter", text: "But pressure makes the number hard to use live.", visualType: "generated" }),
      segment({ lineNumber: 4, speaker: "Stewie", text: "levels.fyi helps benchmark the offer before I answer.", visualType: "company_visual" }),
      segment({ lineNumber: 5, speaker: "Peter", text: "Comment SALARY and I will send the checklist.", visualType: "generated" }),
    ];
    const sopCompliance = buildSopComplianceReport({ plannedSegments, company });
    const report = buildBrollAssetQaReport({
      company,
      sopCompliance,
      segments: [
        renderedSegment({
          lineNumber: 2,
          text: plannedSegments[1]!.text,
          broll: {
            url: "/generated/broll/fake-proof.png",
            start: 0,
            end: 2,
            source: "generated",
            mediaType: "image",
            title: "Generated salary chart",
          },
        }),
      ],
    });

    assert.equal(report.status, "fail");
    assert.ok(report.issues.some((issue) => /Proof\/source slot resolved/i.test(issue.message)));
  });

  it("reviews attached asset QA when product bridge has no attached brand asset", () => {
    const company = COMPANY_CONFIGS.dapital;
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Peter", text: "The English timeline gets the trade late.", visualType: "generated" }),
      segment({ lineNumber: 2, speaker: "Stewie", text: "But speed without execution still leaks alpha.", visualType: "generated" }),
      segment({ lineNumber: 3, speaker: "Peter", text: "Dapital turns the global trading feed into the execution layer.", visualType: "company_visual" }),
      segment({ lineNumber: 4, speaker: "Stewie", text: "Comment ALPHA and I will send the checklist.", visualType: "generated" }),
    ];
    const sopCompliance = buildSopComplianceReport({ plannedSegments, company });
    const report = buildBrollAssetQaReport({
      company,
      sopCompliance,
      segments: plannedSegments.map((item) => renderedSegment({ lineNumber: item.lineNumber, text: item.text })),
    });

    assert.equal(report.status, "fail");
    assert.ok(report.issues.some((issue) => /product_bridge slot has no attached/i.test(issue.message)));
  });

  it("passes attached asset QA for real proof, approved product asset, and CTA card", () => {
    const company = COMPANY_CONFIGS.interviewcoder;
    const plannedSegments = [
      segment({ lineNumber: 1, speaker: "Stewie", text: "This GitHub repo explains the coding pattern.", visualType: "screenshot" }),
      segment({ lineNumber: 2, speaker: "Peter", text: "But live pressure makes the answer disappear.", visualType: "generated" }),
      segment({ lineNumber: 3, speaker: "Stewie", text: "InterviewCoder helps organize edge cases while you talk.", visualType: "company_visual" }),
      segment({ lineNumber: 4, speaker: "Peter", text: "Comment DSA and I will send the checklist.", visualType: "generated" }),
    ];
    const sopCompliance = buildSopComplianceReport({ plannedSegments, company });
    const ctaUrl = `card://${Buffer.from(JSON.stringify({ kind: "cta_card", title: "COMMENT DSA", lines: ["DSA"] })).toString("base64url")}`;
    const report = buildBrollAssetQaReport({
      company,
      sopCompliance,
      segments: [
        renderedSegment({
          lineNumber: 1,
          text: plannedSegments[0]!.text,
          broll: {
            url: "https://github.com/example/repo.png",
            start: 0,
            end: 2,
            source: "google",
            mediaType: "image",
            title: "GitHub repo screenshot",
            attributionUrl: "https://github.com/example/repo",
            attributionSource: "GitHub",
          },
        }),
        renderedSegment({
          lineNumber: 3,
          text: plannedSegments[2]!.text,
          broll: {
            url: "/assets/interviewcoder/product-ui.png",
            start: 0,
            end: 2,
            source: "manual",
            mediaType: "image",
            title: "InterviewCoder product UI",
          },
        }),
        renderedSegment({
          lineNumber: 4,
          text: plannedSegments[3]!.text,
          broll: {
            url: ctaUrl,
            start: 0,
            end: 2,
            source: "generated",
            mediaType: "image",
            title: "COMMENT DSA",
          },
        }),
      ],
    });

    assert.equal(report.status, "pass");
    assert.equal(report.issues.length, 0);
  });

  it("evaluates SOP gate policy as non-blocking during observe-only rollout", () => {
    const decision = evaluateSopGatePolicy(
      {
        status: "fail",
        issues: [
          {
            area: "broll",
            severity: "error",
            lineNumber: 3,
            message: "Proof/source slot uses generated visual.",
          },
        ],
        script: {
          productPlacementPct: 50,
          ctaKeyword: "DSA",
        },
        broll: {
          slots: [],
        },
      },
      "interviewcoder",
    );

    assert.equal(decision?.action, "would_block");
    assert.equal(decision?.blockingEnabled, false);
    assert.equal(decision?.label, "SOP would block");
    assert.deepEqual(decision?.hardBlockCandidates, ["generated_proof"]);
  });

  it("persists SOP compliance into render props", () => {
    const report = buildSopComplianceReport({
      plannedSegments: [
        segment({
          lineNumber: 1,
          speaker: "Stewie",
          text: "This GitHub repo can teach you the coding patterns recruiters keep testing.",
          visualType: "screenshot",
        }),
      ],
      company: COMPANY_CONFIGS.interviewcoder,
    });
    const response: GenerateResponse = {
      fps: 30,
      companyId: "interviewcoder",
      companyAssetFolder: "interviewcoder",
      scriptMode: report.script.scriptMode,
      background: null,
      segments: [
        {
          id: "l1",
          lineNumber: 1,
          text: "This GitHub repo can teach you the coding patterns recruiters keep testing.",
          scriptMode: report.script.scriptMode,
          speaker: "Stewie",
          speakerSource: "manual",
          highlightPhrases: [],
          highlightSource: "none",
          audioUrl: "/audio.mp3",
          durationSec: 1,
          broll: null,
          words: [
            {
              text: "This",
              start: 0,
              end: 0.2,
            },
          ],
        },
      ],
      qualityReport: {
        brollSkipped: [],
        ttsNormalizations: [],
        captionWarnings: [],
        sopCompliance: report,
      },
    };

    const frameProps = toFrameSegments(response);
    assert.equal(frameProps.scriptMode, report.script.scriptMode);
    assert.equal(frameProps.segments[0]?.scriptMode, report.script.scriptMode);
    assert.equal(frameProps.qualityReport?.sopCompliance?.status, report.status);
  });

  it("inspects SOP reports from generated JSON and tolerates missing reports", () => {
    const repoRoot = path.resolve(process.cwd(), "../..");
    const scriptPath = path.join(repoRoot, "scripts/inspect-sop-report.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "sop-inspect-"));
    const reportPath = path.join(dir, "with-report.json");
    const missingPath = path.join(dir, "missing-report.json");
    writeFileSync(
      reportPath,
      JSON.stringify({
        qualityReport: {
          sopCompliance: {
            status: "needs_review",
            issues: [
              {
                area: "script",
                severity: "warning",
                lineNumber: 7,
                message: "Product placement is 58%, outside 65-80%.",
              },
            ],
            script: {
              status: "needs_review",
              productPlacementPct: 58,
              firstProductLineNumber: 7,
              ctaKeyword: "DSA",
              lines: [
                {
                  lineNumber: 1,
                  label: "hook",
                  claimType: "sourced",
                  sourceRequired: true,
                },
              ],
            },
            broll: {
              status: "pass",
              slots: [
                {
                  lineNumber: 1,
                  sopSlotType: "hook_graphic",
                  visualType: "screenshot",
                  sourceRequired: true,
                  generatedProofRisk: false,
                  productAssetRisk: false,
                },
              ],
            },
          },
        },
      }),
    );
    writeFileSync(missingPath, JSON.stringify({ qualityReport: {} }));

    const inspected = spawnSync(process.execPath, [scriptPath, reportPath], {
      encoding: "utf8",
    });
    assert.equal(inspected.status, 0);
    assert.match(inspected.stdout, /SOP: needs_review/);
    assert.match(inspected.stdout, /Script: needs_review, product 58%, first product line 7, CTA DSA/);
    assert.match(inspected.stdout, /B-roll Slots:/);

    const missing = spawnSync(process.execPath, [scriptPath, missingPath], {
      encoding: "utf8",
    });
    assert.equal(missing.status, 0);
    assert.match(missing.stdout, /SOP: missing/);
  });
});

describe("exclusive playback-rate timing authority", () => {
  it("uses the response playbook rate for audio, segment, word, and caption timing", () => {
    const response: GenerateResponse = {
      fps: 30,
      companyId: "dapital",
      companyAssetFolder: "dapital",
      playbackRates: { default: 1.05, stewie: 1.07 },
      background: null,
      segments: [{
        id: "l1",
        lineNumber: 1,
        text: "One exact line",
        speaker: "Peter",
        speakerSource: "manual",
        highlightPhrases: [],
        highlightSource: "none",
        audioUrl: "/generated/audio/example.mp3",
        durationSec: 10,
        broll: null,
        words: [{ text: "One exact line", start: 0, end: 10 }],
      }],
    };
    const frameProps = toFrameSegments(response);
    const rendered = frameProps.segments[0];
    assert.ok(rendered);
    assert.equal(rendered.audioPlaybackRate, 1.05);
    // Exclusive beat companies get 4 frames of tail room after the spoken
    // audio so the last word is not clipped at the sequence boundary; the
    // slot is the sped-up audio length plus that pad.
    assert.equal(rendered.durationInFrames, Math.round(((10 / 1.05) + 4 / 30) * 30));
    assert.equal(rendered.words.at(-1)?.endFrame, rendered.durationInFrames);
    assert.equal(rendered.captionGroups.at(-1)?.endFrame, rendered.durationInFrames);
  });
});

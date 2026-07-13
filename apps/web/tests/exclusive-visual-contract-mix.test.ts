import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildExclusiveVisualPalette,
  buildExclusiveVisualContract,
  exclusiveVisualPalettePrompt,
  validateExclusiveVisualContractBinding,
} from "../lib/exclusiveVisualContract";
import {
  dapitalCandidateSemanticRelevance,
  type DapitalLibraryCandidateSummary,
  type DapitalLibrarySlot,
} from "../lib/dapitalBrollLibrary";
import type { PlannedSegment } from "../lib/types";

const SCRIPT = `Stewie: My laptop froze while a crowded market post filled the screen.
Peter: I opened the original post beside my notes.
Stewie: The missing sentence sat on the screen while I read it again.
Peter: I pointed at the timeline and compared the post with my notes.
Stewie: Dapital keeps market posts together while I compare them.
Peter: Comment ALPHA and I will send the review checklist.`;

const MULTI_AI_SCRIPT = `Stewie: My laptop froze while a crowded market post filled the screen.
Peter: A glass maze trapped the missing sentence behind a floating door.
Stewie: I opened the original post beside my notes.
Peter: A paper bridge folded between two glowing timelines on the wall.
Stewie: I pointed at the timeline and compared the post with my notes.
Peter: A locked calendar floated above the desk while every tab disappeared.
Stewie: I read the original post again beside the laptop screen.
Peter: My notes stayed open while I checked the missing sentence on screen.
Stewie: Dapital keeps market posts together while I compare them.
Peter: Comment ALPHA and I will send the review checklist.`;

function candidate(params: {
  clipId: string;
  slot: DapitalLibrarySlot;
  roles?: DapitalLibrarySlot[];
  official?: boolean;
  rightsStatus?: DapitalLibraryCandidateSummary["rightsStatus"];
}): DapitalLibraryCandidateSummary {
  return {
    clipId: params.clipId,
    slot: params.slot,
    mediaType: "video",
    width: 1920,
    height: 1080,
    durationSec: 6,
    score: 180,
    group: params.official ? "official_v1" : "approved_content",
    summary: `Literal visual for ${params.clipId}`,
    semanticTags: params.official ? ["dapital_official", "product_ui"] : ["screen", "notes", "post"],
    assetIntents: params.official ? ["official_product", "brand_asset"] : ["scene_visual"],
    memeCategories: [],
    hookUseCases: params.slot === "hook_graphic" ? ["opening_reaction"] : [],
    sourceManifest: `manifests/${params.clipId}.yaml`,
    rightsStatus: params.rightsStatus ?? (params.official ? "official_brand_content" : "stock_free_license"),
    allowedUse: "production",
    qaStatus: "pass",
    approvalBasis: "clip_qa",
    librarySlotTypes: params.roles ?? [params.slot],
  };
}

function safeCandidateLoader(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
}): Promise<DapitalLibraryCandidateSummary[]> {
  const official = params.slot === "product_bridge" || params.slot === "cta_card";
  return Promise.resolve([
    candidate({
      clipId: `${params.slot}-${params.segment.lineNumber}-primary`,
      slot: params.slot,
      official,
    }),
    candidate({
      clipId: `${params.slot}-${params.segment.lineNumber}-secondary`,
      slot: params.slot,
      official,
    }),
  ]);
}

describe("exclusive visual contract mixed-source plan", () => {
  it("uses several non-adjacent AI stills when they are more accurate and alternates them with strong gallery matches", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-1",
      script: MULTI_AI_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async (params) => {
        if ([2, 4, 6].includes(params.segment.lineNumber) && params.slot === "concept_visual") {
          return [];
        }
        return safeCandidateLoader(params);
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    const aiOnly = contract.lines.filter((line) =>
      line.expectation === "semantic" &&
      line.slot === "concept_visual" &&
      line.allowAiConcept &&
      line.assetIds.length === 0,
    );
    assert.deepEqual(aiOnly.map((line) => line.lineNumber), [2, 4, 6, 8]);

    const galleryLines = contract.lines.filter((line) =>
      !aiOnly.some((aiLine) => aiLine.lineNumber === line.lineNumber) &&
      line.expectation === "semantic" &&
      line.slot !== "product_bridge" &&
      line.slot !== "cta_card" &&
      line.assetIds.length > 0,
    );
    assert.ok(galleryLines.length >= 2);
    assert.ok(galleryLines.every((line) => line.assetIds.every((assetId) => !/product_bridge|cta_card/.test(assetId))));
    assert.equal(new Set(contract.lines.flatMap((line) => line.assetIds)).size, contract.lines.flatMap((line) => line.assetIds).length);
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", MULTI_AI_SCRIPT), []);

    const adjacent = structuredClone(contract);
    adjacent.lines[2].assetIds = [];
    assert.match(
      validateExclusiveVisualContractBinding(adjacent, "dapital", MULTI_AI_SCRIPT).join(" "),
      /adjacent visual beats/i,
    );

    const productAi = structuredClone(contract);
    productAi.lines[8].allowAiConcept = true;
    assert.match(
      validateExclusiveVisualContractBinding(productAi, "dapital", MULTI_AI_SCRIPT).join(" "),
      /authorizes AI outside/i,
    );
  });

  it("does not impose a four-still ceiling when five alternating semantic scenes genuinely need AI", async () => {
    const script = [
      "Stewie: My laptop froze while a crowded market post filled the screen.",
      "Peter: A glass maze trapped a blinking key behind a floating door.",
      "Stewie: I opened the original post beside my notes.",
      "Peter: A paper bridge folded under a glowing office window.",
      "Stewie: I pointed at the timeline and compared the post with my notes.",
      "Peter: A locked calendar floated above an empty desk.",
      "Stewie: I read the original post again beside the laptop screen.",
      "Peter: A wall of clocks melted around a silent microphone.",
      "Stewie: My notes stayed open while I checked the post on screen.",
      "Peter: A tiny door opened inside a giant keyboard.",
      "Stewie: Dapital keeps market posts together while I compare them.",
      "Peter: Comment ALPHA and I will send the review checklist.",
    ].join("\n");
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-five-ai",
      script,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async (params) => {
        if ([2, 4, 6, 8, 10].includes(params.segment.lineNumber) && params.slot === "concept_visual") {
          return [];
        }
        return safeCandidateLoader(params);
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.deepEqual(
      contract.lines.filter((line) => line.assetIds.length === 0 && line.allowAiConcept)
        .map((line) => line.lineNumber),
      [2, 4, 6, 8, 10],
    );
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", script), []);
  });

  it("fails preflight when every content candidate is also a product/CTA asset", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-no-gallery",
      script: SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) => [candidate({
        clipId: `${slot}-${segment.lineNumber}-multi-role`,
        slot,
        roles: [slot, "product_bridge", "cta_card"],
        official: slot === "product_bridge" || slot === "cta_card",
      })],
    });

    assert.equal(contract.approved, false);
    assert.ok(contract.errors.some((error) => /non-promotional gallery content/i.test(error)));
  });

  it("does not accept stock footage as official product proof from loose UI metadata", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-fake-ui",
      script: SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [candidate({
            clipId: `${slot}-${segment.lineNumber}-stock-ui`,
            slot,
            rightsStatus: "stock_free_license",
            roles: [slot],
          })];
        }
        return safeCandidateLoader({ slot, segment });
      },
    });

    assert.equal(contract.approved, false);
    assert.ok(contract.errors.some((error) => /no approved official/i.test(error)));
  });

  it("allocates globally unique ids even when every row receives the same ranked pool", async () => {
    const galleryIds = ["gallery-shared-1", "gallery-shared-2", "gallery-shared-3", "gallery-shared-4"];
    const officialIds = ["official-shared", "official-secondary", "official-third"];
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-global-unique",
      script: SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot }) => {
        const official = slot === "product_bridge" || slot === "cta_card";
        return (official ? officialIds : galleryIds).map((clipId) => candidate({
          clipId,
          slot,
          roles: official
            ? ["product_bridge", "cta_card"]
            : ["hook_graphic", "concept_visual", "reaction_meme"],
          official,
        })).map((item) => ({
          ...item,
          summary: official
            ? "approved product interface and branded call to action"
            : "laptop screen original post notes missing sentence timeline compare read point",
        }));
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    const assigned = contract.lines.flatMap((line) => line.assetIds);
    assert.equal(new Set(assigned).size, assigned.length);
    assert.equal(contract.lines.filter((line) => line.assetIds.length === 0).length, 1);
    const productId = contract.lines.find((line) => line.slot === "product_bridge")?.assetIds[0];
    const ctaId = contract.lines.find((line) => line.slot === "cta_card")?.assetIds[0];
    assert.ok(productId);
    assert.ok(ctaId);
    assert.notEqual(productId, ctaId);
  });

  it("fails preflight when the safe pool cannot cover every non-AI line without reuse", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-insufficient-unique",
      script: SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot }) => {
        const official = slot === "product_bridge" || slot === "cta_card";
        return [candidate({
          clipId: official ? "one-shared-official" : "one-shared-gallery",
          slot,
          roles: official
            ? ["product_bridge", "cta_card"]
            : ["hook_graphic", "concept_visual", "reaction_meme"],
          official,
        })].map((item) => ({
          ...item,
          summary: official
            ? "approved product interface and branded call to action"
            : "laptop screen original post notes missing sentence timeline compare read point",
        }));
      },
    });

    assert.equal(contract.approved, false);
    assert.ok(contract.errors.some((error) => /globally unique assets/i.test(error)));
  });

  it("rejects a high-score semantic decoy with zero spoken-line overlap", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-semantic-decoy",
      script: SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [candidate({ clipId: `${slot}-${segment.lineNumber}`, slot, official: true })];
        }
        return [candidate({ clipId: `decoy-${slot}-${segment.lineNumber}`, slot })].map((item) => ({
          ...item,
          score: 999,
          summary: "sunset beach vacation ocean waves",
          semanticTags: ["sunset", "beach", "vacation"],
          assetIntents: ["generic_landscape"],
          hookUseCases: [],
        }));
      },
    });

    assert.equal(contract.approved, false);
    assert.equal(contract.lines.flatMap((line) => line.assetIds).some((assetId) => assetId.startsWith("decoy-")), false);
    assert.ok(contract.errors.some((error) => /globally unique|semantically matching/i.test(error)));
  });

  it("does not count an arbitrary weak prefix as semantic overlap", () => {
    const decoy = candidate({ clipId: "weak-prefix-decoy", slot: "concept_visual" });
    decoy.summary = "timeliness habits at a sunset beach";
    decoy.semanticTags = ["timeliness", "sunset", "beach"];
    decoy.assetIntents = ["generic_landscape"];
    assert.deepEqual(
      dapitalCandidateSemanticRelevance(decoy, "I pointed at the timeline."),
      { keywordOverlap: 0, keywordCoverage: 0, matchedKeywords: [] },
    );
  });

  it("keeps palette existence checks loose while hiding product claims from the writer prompt", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "palette-safe",
      angle: "an angle with no matching gallery vocabulary",
      teachingPoint: "a different lesson",
      feature: "approved feature truth comes from the playbook",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [candidate({
            clipId: `${slot}-opaque-id`,
            slot,
            official: true,
          })].map((item) => ({
            ...item,
            summary: "Discover 100x Trades and creator earnings",
            semanticTags: ["100x", "earnings", "old_tagline"],
          }));
        }
        if (slot === "concept_visual") {
          const leakedOfficialContent = candidate({
            clipId: "old-product-as-concept",
            slot,
            roles: ["concept_visual", "proof_source"],
            official: true,
          });
          leakedOfficialContent.summary = "Discover 100x Trades and creator earnings";
          leakedOfficialContent.semanticTags = ["100x", "earnings", "old_tagline"];
          return [leakedOfficialContent, candidate({ clipId: "generic-gallery", slot })];
        }
        return [];
      },
    });

    assert.equal(palette.approved, true, palette.errors.join("\n"));
    const prompt = exclusiveVisualPalettePrompt(palette);
    assert.doesNotMatch(prompt, /100x|earnings|old_tagline/i);
    assert.doesNotMatch(prompt, /old-product-as-concept/i);
    assert.match(prompt, /generic-gallery/);
    assert.match(prompt, /capability=approved_official_product_ui/);
    assert.match(prompt, /capability=approved_official_brand_cta/);
  });

  it("treats a short confirmation as a no-cost gameplay continuation, not another empty AI line", async () => {
    const script = [
      "Stewie: My laptop froze while a crowded market post filled the screen.",
      "Peter: I opened the original post beside my notes.",
      "Stewie: Exactly.",
      "Peter: I pointed at the timeline and compared the post with my notes.",
      "Stewie: Dapital keeps market posts together while I compare them.",
      "Peter: Comment ALPHA and I will send the review checklist.",
    ].join("\n");
    let reactionLoads = 0;
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-continuation",
      script,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async (params) => {
        if (params.slot === "reaction_meme") reactionLoads += 1;
        return safeCandidateLoader(params);
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.equal(reactionLoads, 0);
    const continuation = contract.lines[2];
    assert.equal(continuation.continuePreviousVisual, true);
    assert.equal(continuation.allowAiConcept, false);
    assert.deepEqual(continuation.assetIds, []);
    assert.equal(contract.lines.filter((line) => line.allowAiConcept && line.assetIds.length === 0).length, 1);
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", script), []);
  });
});

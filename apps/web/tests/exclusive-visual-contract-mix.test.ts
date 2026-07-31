import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildExclusiveVisualContract,
  buildExclusiveVisualPalette,
  exclusiveContractLineAllowsAiFallback,
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  EXCLUSIVE_LEGACY_DYNAMIC_MULTI_AI_PLAN_VERSION,
  exclusiveVisualTextAllowsAiConcept,
  exclusiveVisualWriterChecklist,
  exclusiveVisualWriterOutputErrors,
  isExclusiveVisualContract,
  validateExclusiveVisualContractBinding,
  type ExclusiveVisualContractLine,
} from "../lib/exclusiveVisualContract";
import {
  dapitalCandidateSemanticRelevance,
  type DapitalLibraryCandidateSummary,
  type DapitalLibrarySlot,
} from "../lib/dapitalBrollLibrary";
import type { PlannedSegment } from "../lib/types";

const SIX_LINE_SCRIPT = `Stewie: My laptop froze while a crowded market post filled the screen.
Peter: I opened the original post beside my notes.
Stewie: The missing sentence sat on the screen while I read it again.
Peter: I pointed at the timeline and compared the post with my notes.
Stewie: Dapital keeps market posts together while I compare them.
Peter: Comment ALPHA and I'll send you my checklist for reviewing market claims.`;

const CURRENT_SCRIPT = `Stewie: My laptop froze while a crowded market post filled the screen.
Peter: I opened the original post beside my notes.
Stewie: Wait.
Peter: A paper bridge folded beside my desk.
Stewie: Fair.
Peter: I could not compare the post with my note.
Stewie: I read the wording again on my laptop.
Peter: My notes stayed open beside the screen.
Stewie: Dapital keeps market posts together while I compare them.
Peter: The missing sentence now sits beside my note.
Stewie: Exactly.
Peter: Comment ALPHA and I'll send you my checklist for reviewing market claims.`;

function candidate(params: {
  clipId: string;
  slot: DapitalLibrarySlot;
  roles?: DapitalLibrarySlot[];
  official?: boolean;
  proof?: boolean;
  strength?: "strong" | "weak" | "none";
  score?: number;
  reactionCategoryOverlap?: number;
}): DapitalLibraryCandidateSummary {
  const strength = params.strength ?? "strong";
  return {
    clipId: params.clipId,
    slot: params.slot,
    mediaType: "video",
    width: 1920,
    height: 1080,
    durationSec: 6,
    score: params.score ?? 180,
    group: params.official ? "official_v1" : "approved_content",
    summary: params.official
      ? "approved official product interface"
      : "person reads a post beside notes on a laptop screen",
    semanticTags: params.official
      ? ["dapital_official", "product_ui"]
      : ["person", "reads", "post", "notes", "laptop", "screen"],
    assetIntents: params.official
      ? ["official_product", "brand_asset"]
      : params.proof
        ? ["source_screenshot"]
        : ["scene_visual"],
    memeCategories: [],
    hookUseCases: params.slot === "hook_graphic" ? ["opening_reaction"] : [],
    sourceManifest: `manifests/${params.clipId}.yaml`,
    rightsStatus: params.official ? "official_brand_content" : "stock_free_license",
    allowedUse: "production",
    qaStatus: "pass",
    approvalBasis: "clip_qa",
    librarySlotTypes: params.roles ?? [params.slot],
    keywordOverlap: strength === "strong" ? 3 : strength === "weak" ? 1 : 0,
    keywordCoverage: strength === "strong" ? 0.75 : strength === "weak" ? 0.1 : 0,
    matchedKeywords: strength === "none" ? [] : strength === "weak" ? ["post"] : ["post", "notes", "screen"],
    reactionCategoryOverlap: params.reactionCategoryOverlap,
  };
}

function officialFor(slot: DapitalLibrarySlot, lineNumber: number) {
  return candidate({
    clipId: `official-${slot}-${lineNumber}`,
    slot,
    official: true,
  });
}

async function allStrongLoader(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
}): Promise<DapitalLibraryCandidateSummary[]> {
  if (params.slot === "product_bridge" || params.slot === "cta_card") {
    return [officialFor(params.slot, params.segment.lineNumber)];
  }
  return [candidate({
    clipId: `strong-${params.slot}-${params.segment.lineNumber}`,
    slot: params.slot,
  })];
}

async function allAiLoader(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
}): Promise<DapitalLibraryCandidateSummary[]> {
  if (params.slot === "product_bridge" || params.slot === "cta_card") {
    return [officialFor(params.slot, params.segment.lineNumber)];
  }
  return [];
}

async function buildCurrent(
  loader: typeof allStrongLoader | typeof allAiLoader = allStrongLoader,
) {
  return buildExclusiveVisualContract({
    companyId: "dapital",
    referenceId: "G09",
    script: CURRENT_SCRIPT,
    approvedCtaTokens: ["ALPHA"],
    authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
    candidateLoader: loader,
  });
}

describe("semantic gallery-first visual contract", () => {
  it("uses a strong approved gallery match before AI", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gallery-first",
      script: SIX_LINE_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        // Line 2 (a non-hook semantic line): hook lines rank by retention
        // pool instead, so the strong-vs-weak precedence is asserted on a
        // concept line.
        if (segment.lineNumber === 2) {
          return [
            candidate({ clipId: "weak-high-score", slot, strength: "weak", score: 999 }),
            candidate({ clipId: "strong-lower-score", slot, strength: "strong", score: 60 }),
          ];
        }
        return [];
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.deepEqual(contract.lines[1]?.assetIds, ["strong-lower-score"]);
    assert.equal(contract.lines[1]?.allowAiConcept, true);
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", SIX_LINE_SCRIPT), []);
  });

  it("uses a keyword-relevant library clip before AI and keeps AI for true gaps", async () => {
    // Operator hierarchy: an approved clip that matched a spoken-line keyword
    // (even below the strong-coverage bar) outranks AI; AI is reserved for
    // lines where the library has nothing relevant (see the all-AI test).
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "weak-to-library",
      script: SIX_LINE_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        return [candidate({
          clipId: `weak-decoy-${segment.lineNumber}`,
          slot,
          strength: "weak",
          score: 999,
        })];
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    const semantic = contract.lines.filter(
      (line) => line.expectation === "semantic" && !line.continuePreviousVisual,
    );
    assert.ok(semantic.length > 0);
    assert.ok(semantic.every(
      (line) => line.assetIds.length === 1 && line.assetIds[0] === `weak-decoy-${line.lineNumber}`,
    ));
  });

  it("allows adjacent AI fallbacks and an all-AI semantic plan", async () => {
    const contract = await buildCurrent(allAiLoader);

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.deepEqual(contract.lines.slice(0, 2).map((line) => line.assetIds), [[], []]);
    assert.ok(contract.lines.slice(0, 2).every((line) => line.allowAiConcept));
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", CURRENT_SCRIPT), []);
  });

  it("allows an all-gallery semantic plan with zero AI quota", async () => {
    const contract = await buildCurrent(allStrongLoader);

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    const aiFallbacks = contract.lines.filter((line) =>
      line.allowAiConcept && line.assetIds.length === 0,
    );
    assert.equal(aiFallbacks.length, 0);
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", CURRENT_SCRIPT), []);
  });

  it("keeps using the strongest gallery clip across matching lines instead of buying AI for uniqueness", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "shared-gallery",
      script: SIX_LINE_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        return [candidate({
          clipId: "one-shared-gallery",
          slot,
          roles: ["hook_graphic", "concept_visual", "reaction_meme"],
        })];
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    const visualSemanticLines = contract.lines.filter((line) =>
      line.expectation === "semantic" && !line.continuePreviousVisual,
    );
    assert.ok(visualSemanticLines.length > 1);
    assert.ok(visualSemanticLines.every((line) => line.assetIds[0] === "one-shared-gallery"));
  });

  it("treats an explicit reaction-category match as a strong gallery match", async () => {
    const reactionScript = SIX_LINE_SCRIPT.replace(
      "Peter: I opened the original post beside my notes.",
      "Peter: Seriously, that was absolutely ridiculous and completely confusing beyond anything I expected.",
    );
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "reaction-category-gallery",
      script: reactionScript,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        if (slot === "reaction_meme") {
          return [candidate({
            clipId: "category-only-reaction",
            slot,
            strength: "none",
            reactionCategoryOverlap: 1,
          })];
        }
        return [];
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    const reactionLine = contract.lines.find((line) => line.slot === "reaction_meme");
    assert.ok(reactionLine);
    assert.equal(reactionLine.continuePreviousVisual, false);
    assert.deepEqual(reactionLine.assetIds, ["category-only-reaction"]);
  });

  it("treats a short reaction as a no-cost continuation", async () => {
    let reactionLoads = 0;
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "continuation",
      script: CURRENT_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
      candidateLoader: async (params) => {
        if (params.slot === "reaction_meme") reactionLoads += 1;
        return allStrongLoader(params);
      },
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.equal(reactionLoads, 0);
    for (const index of [2, 4, 10]) {
      const line = contract.lines[index];
      assert.equal(line?.continuePreviousVisual, true);
      assert.equal(line?.allowAiConcept, false);
      assert.deepEqual(line?.assetIds, []);
    }
  });

  it("keeps product, literal proof, and CTA roles real-only", async () => {
    const missingOfficial = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "missing-official",
      script: SIX_LINE_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) => slot === "product_bridge"
        ? [candidate({ clipId: `stock-ui-${segment.lineNumber}`, slot })]
        : [],
    });
    assert.equal(missingOfficial.approved, false);
    assert.match(missingOfficial.errors.join(" "), /no approved official product_bridge|no approved official cta_card/i);

    const literalScript = `Stewie: A report says 73% of traders missed the source.
Peter: Dapital keeps market posts together while I compare them.
Stewie: Comment ALPHA and I'll send you my checklist for reviewing market claims.`;
    const missingProof = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "missing-proof",
      script: literalScript,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async ({ slot, segment }) =>
        slot === "product_bridge" || slot === "cta_card"
          ? [officialFor(slot, segment.lineNumber)]
          : [],
    });
    assert.equal(missingProof.approved, false);
    assert.match(missingProof.errors.join(" "), /trusted source receipt/i);
    assert.match(missingProof.errors.join(" "), /real proof asset/i);
    assert.equal(missingProof.lines[0]?.allowAiConcept, false);

    const withProof = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "real-proof",
      script: literalScript,
      approvedCtaTokens: ["ALPHA"],
      sourceReceiptIds: ["receipt-1"],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "proof_source") {
          return [candidate({ clipId: "real-proof", slot, proof: true })];
        }
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        return [];
      },
    });
    assert.equal(withProof.approved, true, withProof.errors.join("\n"));
    assert.deepEqual(withProof.lines[0]?.assetIds, ["real-proof"]);

    const exactlyBoundProof = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "exact-proof",
      script: literalScript,
      approvedCtaTokens: ["ALPHA"],
      sourceReceipts: [{
        receiptId: "receipt-73",
        proofAssetId: "proof-for-73",
        claim: "73% of traders missed the source",
      }],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "proof_source") {
          return [
            candidate({ clipId: "unrelated-approved-proof", slot, proof: true }),
            candidate({ clipId: "proof-for-73", slot, proof: true }),
          ];
        }
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        return [];
      },
    });
    assert.equal(exactlyBoundProof.approved, true, exactlyBoundProof.errors.join("\n"));
    assert.equal(exactlyBoundProof.lines[0]?.sourceReceiptId, "receipt-73");
    assert.deepEqual(exactlyBoundProof.lines[0]?.assetIds, ["proof-for-73"]);
    const missingReceiptBinding = structuredClone(exactlyBoundProof);
    delete missingReceiptBinding.lines[0].sourceReceiptId;
    assert.match(
      validateExclusiveVisualContractBinding(missingReceiptBinding, "dapital", literalScript).join(" "),
      /literal claim without its source receipt/i,
    );

    const ambiguousProof = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "ambiguous-proof",
      script: literalScript,
      approvedCtaTokens: ["ALPHA"],
      sourceReceipts: [
        { receiptId: "receipt-12", proofAssetId: "proof-for-12", claim: "12 exchanges changed fees" },
        { receiptId: "receipt-44", proofAssetId: "proof-for-44", claim: "44 funds reported inflows" },
      ],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "proof_source") {
          return [
            candidate({ clipId: "proof-for-12", slot, proof: true }),
            candidate({ clipId: "proof-for-44", slot, proof: true }),
          ];
        }
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        return [];
      },
    });
    assert.equal(ambiguousProof.approved, false);
    assert.match(ambiguousProof.errors.join(" "), /trusted source receipt/i);

    const combinedFacts = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "combined-facts",
      script: literalScript.replace("73% of traders", "73% of traders while 44 funds"),
      approvedCtaTokens: ["ALPHA"],
      sourceReceipts: [
        { receiptId: "receipt-73", proofAssetId: "proof-for-73", claim: "73% of traders missed the source" },
        { receiptId: "receipt-44", proofAssetId: "proof-for-44", claim: "44 funds reported inflows" },
      ],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "proof_source") {
          return [
            candidate({ clipId: "proof-for-73", slot, proof: true }),
            candidate({ clipId: "proof-for-44", slot, proof: true }),
          ];
        }
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        return [];
      },
    });
    assert.equal(combinedFacts.approved, false);
    assert.match(combinedFacts.errors.join(" "), /trusted source receipt/i);

    const shallowEntityMatch = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "shallow-entity-match",
      script: literalScript.replace(
        "A report says 73% of traders missed the source.",
        "A report says Coinbase looked nervous.",
      ),
      approvedCtaTokens: ["ALPHA"],
      sourceReceipts: [{
        receiptId: "coinbase-revenue",
        proofAssetId: "proof-for-coinbase-revenue",
        claim: "Coinbase quarterly revenue reached $1.2 billion",
      }],
      candidateLoader: async ({ slot, segment }) => {
        if (slot === "proof_source") {
          return [candidate({ clipId: "proof-for-coinbase-revenue", slot, proof: true })];
        }
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialFor(slot, segment.lineNumber)];
        }
        return [];
      },
    });
    assert.equal(shallowEntityMatch.approved, false);
    assert.match(shallowEntityMatch.errors.join(" "), /trusted source receipt/i);
  });

  it("allows current twelve-line authority to be genuinely content-only", async () => {
    const contentOnlyScript = CURRENT_SCRIPT
      .replace(
        "Stewie: Dapital keeps market posts together while I compare them.",
        "Stewie: The missing sentence changed the entire argument in my notes.",
      )
      .replace(
        "Peter: Comment ALPHA and I'll send you my checklist for reviewing market claims.",
        "Peter: Which side wins, the loud caption or the original post?",
      );
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "content-only",
      script: contentOnlyScript,
      approvedCtaTokens: ["ALPHA"],
      authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
      integrationStyle: "none",
      candidateLoader: async () => [],
    });
    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.equal(contract.integrationStyle, "none");
    assert.ok(contract.lines.every((line) =>
      line.expectation !== "official_product" && line.expectation !== "cta"
    ));
    assert.deepEqual(
      validateExclusiveVisualContractBinding(contract, "dapital", contentOnlyScript),
      [],
    );
  });

  it("defensively denies AI for proof, product, and CTA slots even after expectation tampering", () => {
    const base: ExclusiveVisualContractLine = {
      lineNumber: 1,
      spokenText: "A natural semantic line.",
      expectation: "semantic",
      slot: "concept_visual",
      visualIntent: "semantic",
      assetIds: [],
      allowAiConcept: true,
    };
    for (const slot of ["hook_graphic", "concept_visual", "reaction_meme"] as const) {
      assert.equal(exclusiveContractLineAllowsAiFallback({ ...base, slot }), true, slot);
    }
    for (const slot of ["proof_source", "product_bridge", "cta_card"] as const) {
      assert.equal(exclusiveContractLineAllowsAiFallback({ ...base, slot }), false, slot);
    }
    assert.equal(exclusiveContractLineAllowsAiFallback({ ...base, assetIds: ["real"] }), false);
  });

  it("keeps the current 12-line copy authority while retiring writer anchors", async () => {
    const contract = await buildCurrent(allAiLoader);
    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.equal(contract.authoringPlanVersion, EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION);
    assert.equal(contract.authoringAnchors, undefined);

    const withEmptyLegacyMetadata = structuredClone(contract);
    withEmptyLegacyMetadata.authoringAnchors = [];
    assert.match(
      validateExclusiveVisualContractBinding(withEmptyLegacyMetadata, "dapital", CURRENT_SCRIPT).join(" "),
      /must not carry retired writer anchor metadata/i,
    );

    const legacy = structuredClone(contract);
    legacy.authoringPlanVersion = EXCLUSIVE_LEGACY_DYNAMIC_MULTI_AI_PLAN_VERSION;
    assert.equal(isExclusiveVisualContract(legacy), true);
    assert.match(
      validateExclusiveVisualContractBinding(legacy, "dapital", CURRENT_SCRIPT).join(" "),
      /readable but cannot authorize current production/i,
    );
  });

  it("still enforces current line count, line 9 product, and line 12 CTA", async () => {
    const eleven = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "G09",
      script: CURRENT_SCRIPT.split("\n").slice(0, 11).join("\n"),
      approvedCtaTokens: ["ALPHA"],
      authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
      candidateLoader: allAiLoader,
    });
    assert.equal(eleven.approved, false);
    assert.match(eleven.errors.join(" "), /requires exactly 12 dialogue lines/i);
    assert.match(eleven.errors.join(" "), /canonical CTA on line 12/i);

    const wrongProduct = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "G09",
      script: CURRENT_SCRIPT.replace(
        "Stewie: Dapital keeps market posts together while I compare them.",
        "Stewie: I kept comparing the post with my notes.",
      ),
      approvedCtaTokens: ["ALPHA"],
      authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
      candidateLoader: allAiLoader,
    });
    assert.equal(wrongProduct.approved, false);
    assert.match(wrongProduct.errors.join(" "), /official product bridge on line 9/i);
  });

  it("fails closed when runtime input bypasses the current authoring-plan type", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "bad-runtime-version",
      script: CURRENT_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      authoringPlanVersion: "future-unknown-plan" as never,
      candidateLoader: allAiLoader,
    });

    assert.equal(contract.approved, false);
    assert.equal(contract.authoringPlanVersion, undefined);
    assert.match(contract.errors.join(" "), /unsupported exclusive visual authoring plan version/i);
  });

  it("approves palette preflight without any content gallery", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G09",
      angle: "a natural personal scene",
      teachingPoint: "compare visible wording",
      feature: "approved product truth",
      candidateLoader: async ({ slot }) =>
        slot === "product_bridge" || slot === "cta_card"
          ? [officialFor(slot, 1)]
          : [],
    });

    assert.equal(palette.approved, true, palette.errors.join("\n"));
    assert.deepEqual(palette.slots.hook_graphic, []);
    assert.deepEqual(palette.slots.concept_visual, []);
  });

  it("keeps product and CTA inventory as the only palette blockers", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G10",
      angle: "a natural personal scene",
      teachingPoint: "compare visible wording",
      feature: "approved product truth",
      candidateLoader: async ({ slot }) => slot === "product_bridge"
        ? [officialFor(slot, 1)]
        : [],
    });

    assert.equal(palette.approved, false);
    assert.match(palette.errors.join(" "), /No approved cta_card asset/i);
    assert.doesNotMatch(palette.errors.join(" "), /gallery|anchor/i);
  });

  it("gives the writer one script-first checklist with no quotas, tags, or alternation puzzle", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G09",
      angle: "a natural personal scene",
      teachingPoint: "compare visible wording",
      feature: "approved product truth",
      candidateLoader: async ({ slot }) =>
        slot === "product_bridge" || slot === "cta_card"
          ? [officialFor(slot, 1)]
          : [],
    });
    const checklist = exclusiveVisualWriterChecklist([palette]);

    assert.match(checklist, /server—not the writer—chooses/i);
    assert.match(checklist, /no writer-side gallery quota, AI quota, or alternation puzzle/i);
    assert.doesNotMatch(checklist, /mandatory_exact_words|HOOK_ANCHOR|CONCEPT_ANCHOR|privately label every turn/i);
  });

  it("still rejects planner ids and labels if they leak into copy", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G09",
      angle: "a natural personal scene",
      teachingPoint: "compare visible wording",
      feature: "approved product truth",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") return [officialFor(slot, 1)];
        if (slot === "concept_visual") {
          return [candidate({ clipId: "private-gallery-clip-42", slot })];
        }
        return [];
      },
    });

    assert.deepEqual(
      exclusiveVisualWriterOutputErrors(palette, {
        angle: "G09 — private-gallery-clip-42",
        script: "Peter: Natural dialogue.",
      }),
      ["angle exposes internal visual planner metadata"],
    );
    assert.deepEqual(
      exclusiveVisualWriterOutputErrors(palette, {
        angle: "G09 — natural title",
        script: "Peter: The concept_anchor_2 belongs here.",
      }),
      ["dialogue exposes internal visual planner metadata"],
    );
  });

  it("does not let a high score or weak token prefix fake semantic relevance", () => {
    const decoy = candidate({
      clipId: "weak-prefix-decoy",
      slot: "concept_visual",
      strength: "none",
      score: 999,
    });
    decoy.summary = "timeliness habits at a sunset beach";
    decoy.semanticTags = ["timeliness", "sunset", "beach"];
    decoy.assetIntents = ["generic_landscape"];
    delete decoy.keywordOverlap;
    delete decoy.keywordCoverage;
    delete decoy.matchedKeywords;

    assert.deepEqual(
      dapitalCandidateSemanticRelevance(decoy, "I pointed at the timeline."),
      { keywordOverlap: 0, keywordCoverage: 0, matchedKeywords: [] },
    );
  });

  it("keeps the concrete-object detector only for short-continuation classification", () => {
    for (const text of [
      "You spun your chair away from the folded printout.",
      "The original wording was still on the folded page.",
      "You were reading the saved page slowly.",
    ]) {
      assert.equal(exclusiveVisualTextAllowsAiConcept(text), true, text);
    }
    for (const text of [
      "That was my turn.",
      "There is room for doubt.",
      "We are on the same page.",
      "The idea clicked.",
      "Walk me through it.",
      "It is your call.",
    ]) {
      assert.equal(exclusiveVisualTextAllowsAiConcept(text), false, text);
    }
  });
});

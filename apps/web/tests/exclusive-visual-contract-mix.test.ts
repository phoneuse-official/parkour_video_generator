import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildExclusiveVisualPalette,
  buildExclusiveVisualContract,
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  exclusiveVisualPalettePrompt,
  exclusiveVisualTextAllowsAiConcept,
  exclusiveVisualWriterOutputErrors,
  exclusiveVisualWriterChecklist,
  validateExclusiveVisualContractBinding,
} from "../lib/exclusiveVisualContract";
import {
  dapitalCandidateSemanticRelevance,
  type DapitalLibraryCandidateSummary,
  type DapitalLibrarySlot,
} from "../lib/dapitalBrollLibrary";
import { sourceFreeInventoryLexicalIssues } from "../lib/exclusiveSourceFreeLexical";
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

const AUTHORING_VARIANTS = [
  { summary: "person reads a phone notification at night", tags: ["person", "reads", "phone", "notification", "night"] },
  { summary: "analyst checks a chart on a desk monitor", tags: ["analyst", "checks", "chart", "desk", "monitor"] },
  { summary: "writer compares notes beside a laptop screen", tags: ["writer", "compares", "notes", "laptop", "screen"] },
] as const;

function authorableCandidate(params: {
  clipId: string;
  slot: DapitalLibrarySlot;
  variant: number;
}): DapitalLibraryCandidateSummary {
  const item = candidate({ clipId: params.clipId, slot: params.slot });
  const variant = AUTHORING_VARIANTS[params.variant % AUTHORING_VARIANTS.length]!;
  item.summary = variant.summary;
  item.semanticTags = [...variant.tags];
  return item;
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

  it("reports exact mandatory-AI pairs that have no strong gallery separator", async () => {
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-adjacent-mandatory-ai",
      script: MULTI_AI_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async (params) => {
        if ([2, 3].includes(params.segment.lineNumber) && params.slot === "concept_visual") {
          return [];
        }
        return safeCandidateLoader(params);
      },
    });

    assert.equal(contract.approved, false);
    assert.match(
      contract.errors.join(" "),
      /Mandatory AI lines 2 and 3 cannot satisfy the non-adjacent AI\/gallery mix because no strongly matched gallery line exists between them/i,
    );
  });

  it("reports weak approved overlap as an unbindable non-AI semantic line", async () => {
    const script = SCRIPT.replace(
      "Peter: I opened the original post beside my notes.",
      "Peter: The uncertainty kept unfolding beyond anything I could clearly explain.",
    );
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "gold-weak-only",
      script,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: async (params) => {
        if (params.segment.lineNumber === 2 && params.slot === "concept_visual") {
          const weak = candidate({ clipId: "weak-overlap", slot: params.slot });
          weak.keywordOverlap = 1;
          weak.keywordCoverage = 0.1;
          weak.matchedKeywords = ["uncertainty"];
          return [weak];
        }
        return safeCandidateLoader(params);
      },
    });

    assert.equal(contract.approved, false);
    assert.match(
      contract.errors.join(" "),
      /Line 2 has no semantically matching approved asset and is not eligible for an AI concept still/i,
    );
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

  it("retains the reference and publishes three strongly matchable safe authoring anchors", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G09",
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
          return [
            leakedOfficialContent,
            authorableCandidate({ clipId: "generic-gallery-one", slot, variant: 1 }),
            authorableCandidate({ clipId: "generic-gallery-two", slot, variant: 2 }),
          ];
        }
        if (slot === "hook_graphic") {
          return [authorableCandidate({ clipId: "generic-hook-gallery", slot, variant: 0 })];
        }
        return [];
      },
    });

    assert.equal(palette.approved, true, palette.errors.join("\n"));
    assert.equal(palette.referenceId, "G09");
    assert.equal(palette.authoringAnchors.length, 3);
    assert.equal(palette.authoringAnchors[0]?.slot, "hook_graphic");
    assert.deepEqual(
      palette.authoringAnchors.slice(1).map((anchor) => anchor.slot),
      ["concept_visual", "concept_visual"],
    );
    assert.equal(new Set(palette.authoringAnchors.map((anchor) => anchor.clipId)).size, 3);
    for (const anchor of palette.authoringAnchors) {
      assert.ok(anchor.matchTerms.length >= 3);
      assert.deepEqual(sourceFreeInventoryLexicalIssues("dapital", anchor.matchTerms.join(" ")), []);
      assert.ok(anchor.matchTerms.every((term) =>
        sourceFreeInventoryLexicalIssues("dapital", term).length === 0
      ));
      const sourceCandidate = palette.slots[anchor.slot]?.find((item) => item.clipId === anchor.clipId);
      assert.ok(sourceCandidate);
      const relevance = dapitalCandidateSemanticRelevance(sourceCandidate, anchor.matchTerms.join(" "));
      assert.ok(
        (relevance.keywordOverlap >= 1 && relevance.keywordCoverage >= 0.5) ||
        (relevance.keywordOverlap >= 2 && relevance.keywordCoverage >= 0.3) ||
        relevance.keywordOverlap >= 3,
      );
    }
    const prompt = exclusiveVisualPalettePrompt(palette);
    assert.doesNotMatch(prompt, /100x|earnings|old_tagline/i);
    assert.doesNotMatch(prompt, /old-product-as-concept/i);
    assert.match(prompt, /VISUAL PALETTE FOR G09/);
    assert.match(prompt, /REQUIRED HOOK GALLERY ANCHOR \(LINE 1; hook-only, never AI\)/);
    assert.equal((prompt.match(/REQUIRED LATER GALLERY ANCHOR \d/g) ?? []).length, 2);
    assert.doesNotMatch(prompt, /TURN 4 ONLY|TURN 8 ONLY/i);
    assert.equal((prompt.match(/mandatory_exact_words=/g) ?? []).length, 3);
    assert.match(prompt, /all three mandatory_exact_words verbatim together/i);
    assert.match(prompt, /NEVER write, say, paraphrase, or place an anchor label in dialogue/i);
    assert.doesNotMatch(prompt, /generic-hook-gallery|generic-gallery-one|generic-gallery-two/i);
    assert.match(prompt, /analyst checks a chart on a desk monitor/i);
    assert.match(prompt, /writer compares notes beside a laptop screen/i);
    assert.match(prompt, /capability=approved_official_product_ui/);
    assert.match(prompt, /capability=approved_official_brand_cta/);
    assert.deepEqual(exclusiveVisualWriterOutputErrors(palette, {
      angle: "G09 — a natural title",
      script: "Stewie: A phone notification fills the screen.",
    }), []);
    assert.deepEqual(exclusiveVisualWriterOutputErrors(palette, {
      angle: "G09 — generic gallery one",
      script: "Stewie: A phone notification fills the screen.",
    }), ["angle exposes internal visual planner metadata"]);
    assert.deepEqual(exclusiveVisualWriterOutputErrors(palette, {
      angle: "G09 — a natural title",
      script: "Stewie: The generic-gallery-two screen appears.",
    }), ["dialogue exposes internal visual planner metadata"]);
  });

  it("filters every writer-exposed anchor term through the final source-free lexical gate", async () => {
    assert.match(sourceFreeInventoryLexicalIssues("dapital", "chart_move").join(" "), /qualitative market claim/i);
    assert.match(sourceFreeInventoryLexicalIssues("cluely", "on_screen overlay").join(" "), /surveillance/i);
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G09",
      angle: "a personal desk comparison",
      teachingPoint: "compare visible notes",
      feature: "approved feature truth",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [candidate({ clipId: `${slot}-official-safe`, slot, official: true })];
        }
        if (slot === "hook_graphic") {
          return [authorableCandidate({ clipId: "safe-hook-lexical", slot, variant: 0 })];
        }
        if (slot === "concept_visual") {
          const pressureTerm = candidate({ clipId: "a-pressure-term", slot });
          pressureTerm.score = 999;
          pressureTerm.summary = "trader desk reviewing candlestick chart monitor move observed";
          pressureTerm.semanticTags = [
            "trader", "desk", "reviewing", "candlestick", "chart", "monitor", "move", "observed",
          ];
          return [
            pressureTerm,
            authorableCandidate({ clipId: "safe-concept-lexical", slot, variant: 2 }),
          ];
        }
        return [];
      },
    });

    assert.equal(palette.approved, true, palette.errors.join("\n"));
    assert.equal(palette.authoringAnchors.length, 3);
    assert.ok(palette.authoringAnchors.some((anchor) => anchor.clipId === "a-pressure-term"));
    for (const anchor of palette.authoringAnchors) {
      const writerText = `${anchor.scene} ${anchor.matchTerms.join(" ")}`;
      assert.doesNotMatch(writerText, /\bmoves?\b/i);
      assert.deepEqual(sourceFreeInventoryLexicalIssues("dapital", writerText), []);
      assert.ok(anchor.matchTerms.every((term) =>
        sourceFreeInventoryLexicalIssues("dapital", term).length === 0
      ));
    }
    const prompt = exclusiveVisualPalettePrompt(palette);
    assert.doesNotMatch(prompt, /\bmoves?\b/i);
    for (const option of prompt.split("\n").filter((line) => /_graphic option|_visual option|_meme option/.test(line))) {
      assert.deepEqual(sourceFreeInventoryLexicalIssues("dapital", option), []);
    }
  });

  it("fails palette preflight before provider work when safe distinct anchors are incomplete", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G10",
      angle: "a folded screenshot beside personal notes",
      teachingPoint: "compare the visible wording",
      feature: "approved feature truth",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [candidate({ clipId: `${slot}-official`, slot, official: true })];
        }
        if (slot === "hook_graphic") {
          return [authorableCandidate({ clipId: "one-safe-hook", slot, variant: 0 })];
        }
        if (slot === "concept_visual") {
          return [authorableCandidate({ clipId: "one-safe-concept", slot, variant: 1 })];
        }
        return [];
      },
    });

    assert.equal(palette.approved, false);
    assert.equal(palette.referenceId, "G10");
    assert.equal(palette.authoringAnchors.length, 2);
    assert.match(palette.errors.join(" "), /Fewer than 2 distinct safe strongly authorable concept_visual anchors/i);

    const missingHook = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G10",
      angle: "a folded screenshot beside personal notes",
      teachingPoint: "compare the visible wording",
      feature: "approved feature truth",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [candidate({ clipId: `${slot}-official`, slot, official: true })];
        }
        if (slot === "concept_visual") {
          return [1, 2].map((index) => authorableCandidate({
            clipId: `safe-concept-${index}`,
            slot,
            variant: index,
          }));
        }
        return [];
      },
    });
    assert.equal(missingHook.approved, false);
    assert.match(missingHook.errors.join(" "), /No safe strongly authorable hook_graphic anchor/i);
  });

  it("requires concept anchors to be independently authorable, not only different clip ids", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G10",
      angle: "a fictional personal comparison",
      teachingPoint: "compare visible notes",
      feature: "approved feature truth",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [candidate({ clipId: `${slot}-official`, slot, official: true })];
        }
        if (slot === "hook_graphic") {
          return [authorableCandidate({ clipId: "semantic-hook", slot, variant: 0 })];
        }
        if (slot === "concept_visual") {
          const first = authorableCandidate({ clipId: "semantic-concept-a", slot, variant: 1 });
          const duplicate = authorableCandidate({ clipId: "semantic-concept-b", slot, variant: 1 });
          const distinct = authorableCandidate({ clipId: "semantic-concept-c", slot, variant: 2 });
          first.score = 300;
          duplicate.score = 299;
          distinct.score = 200;
          return [first, duplicate, distinct];
        }
        return [];
      },
    });

    assert.equal(palette.approved, true, palette.errors.join("\n"));
    assert.deepEqual(
      palette.authoringAnchors.filter((anchor) => anchor.slot === "concept_visual").map((anchor) => anchor.clipId),
      ["semantic-concept-a", "semantic-concept-c"],
    );
  });

  it("excludes company-specific unsafe authoring candidates without weakening approved inventory", async () => {
    const unsafeByCompany = {
      dapital: ["cash profit bitcoin crypto crash pump dump", "screen notes post"],
      cluely: ["hidden invisible record listen screen-share exact-answer bypass cheat", "laptop notes meeting"],
    } as const;
    for (const companyId of ["dapital", "cluely"] as const) {
      const [unsafeText] = unsafeByCompany[companyId];
      const palette = await buildExclusiveVisualPalette({
        companyId,
        referenceId: "G11",
        angle: "a source-free personal scene",
        teachingPoint: "a safe visible comparison",
        feature: "approved feature truth",
        candidateLoader: async ({ slot }) => {
          if (slot === "product_bridge" || slot === "cta_card") {
            return [candidate({ clipId: `${companyId}-${slot}-official`, slot, official: true })];
          }
          if (slot !== "hook_graphic" && slot !== "concept_visual") return [];
          const unsafe = candidate({ clipId: `${companyId}-${slot}-unsafe`, slot });
          unsafe.score = 999;
          unsafe.summary = unsafeText;
          unsafe.semanticTags = unsafeText.split(/\s+/);
          const needed = slot === "hook_graphic" ? 1 : 2;
          return [unsafe, ...Array.from({ length: needed }, (_, index) => {
            const safe = authorableCandidate({
              clipId: `${companyId}-${slot}-safe-${index + 1}`,
              slot,
              variant: slot === "hook_graphic" ? 0 : index + 1,
            });
            safe.score = 100 - index;
            return safe;
          })];
        },
      });

      assert.equal(palette.approved, true, palette.errors.join("\n"));
      assert.equal(palette.authoringAnchors.length, 3);
      assert.ok(palette.authoringAnchors.every((anchor) => !anchor.clipId.endsWith("-unsafe")));
      assert.ok(palette.slots.hook_graphic?.some((item) => item.clipId.endsWith("-unsafe")));
      const prompt = exclusiveVisualPalettePrompt(palette);
      assert.doesNotMatch(prompt, new RegExp(unsafeText.split(" ").join("|"), "i"));
    }
  });

  it("filters unsafe official capability media before product and CTA authority", async () => {
    const officialCandidates = (slot: "product_bridge" | "cta_card") => {
      const unsafe = candidate({
        clipId: slot === "product_bridge"
          ? "cluely_official_cheating_tool_ad__exact_quiz_answer"
          : "cluely_official_cheating_tool_ad__logo_taglines_card",
        slot,
        official: true,
      });
      unsafe.score = 999;
      unsafe.summary = "approved toolbar card";
      unsafe.semanticTags = ["toolbar", "card"];
      const safe = candidate({
        clipId: `cluely-safe-${slot}`,
        slot,
        official: true,
      });
      safe.score = 100;
      safe.summary = slot === "product_bridge"
        ? "live call context panel"
        : "official brand close";
      safe.semanticTags = slot === "product_bridge"
        ? ["live", "call", "context", "panel"]
        : ["brand", "close", "logo"];
      return [unsafe, safe];
    };
    const palette = await buildExclusiveVisualPalette({
      companyId: "cluely",
      referenceId: "G12",
      angle: "a fictional meeting question",
      teachingPoint: "organize personal notes",
      feature: "approved live context organization",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return officialCandidates(slot);
        }
        if (slot === "hook_graphic") {
          return [authorableCandidate({ clipId: "cluely-safe-hook", slot, variant: 0 })];
        }
        if (slot === "concept_visual") {
          return [1, 2].map((variant) => authorableCandidate({
            clipId: `cluely-safe-concept-${variant}`,
            slot,
            variant,
          }));
        }
        return [];
      },
    });

    assert.equal(palette.approved, true, palette.errors.join("\n"));
    assert.deepEqual(palette.slots.product_bridge?.map((item) => item.clipId), ["cluely-safe-product_bridge"]);
    assert.deepEqual(palette.slots.cta_card?.map((item) => item.clipId), ["cluely-safe-cta_card"]);
    assert.doesNotMatch(exclusiveVisualPalettePrompt(palette), /cheating|quiz|answer|taglines/i);

    const blocked = await buildExclusiveVisualPalette({
      companyId: "cluely",
      referenceId: "G12",
      angle: "a fictional meeting question",
      teachingPoint: "organize personal notes",
      feature: "approved live context organization",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [officialCandidates(slot)[0]!];
        }
        if (slot === "hook_graphic") {
          return [authorableCandidate({ clipId: "cluely-safe-hook", slot, variant: 0 })];
        }
        if (slot === "concept_visual") {
          return [1, 2].map((variant) => authorableCandidate({
            clipId: `cluely-safe-concept-${variant}`,
            slot,
            variant,
          }));
        }
        return [];
      },
    });
    assert.equal(blocked.approved, false);
    assert.match(blocked.errors.join(" "), /No approved product_bridge asset|No approved cta_card asset/i);
  });

  it("keeps licensed literal-source metadata out of source-free authoring anchors", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G46",
      angle: "a fictional source-free personal scene",
      teachingPoint: "compare visible wording",
      feature: "approved feature truth",
      candidateLoader: async ({ slot }) => {
        if (slot === "product_bridge" || slot === "cta_card") {
          return [candidate({ clipId: `${slot}-official`, slot, official: true })];
        }
        if (slot === "hook_graphic") {
          const literalSource = candidate({ clipId: "licensed-place-literal", slot });
          literalSource.score = 999;
          literalSource.summary = "Tokyo crowd crossing timelapse";
          literalSource.semanticTags = ["asia_city", "global_signal"];
          return [literalSource, authorableCandidate({
            clipId: "safe-source-free-hook",
            slot,
            variant: 0,
          })];
        }
        if (slot === "concept_visual") {
          return [1, 2].map((index) => authorableCandidate({
            clipId: `safe-source-free-concept-${index}`,
            slot,
            variant: index,
          }));
        }
        return [];
      },
    });

    assert.equal(palette.approved, true, palette.errors.join("\n"));
    assert.ok(palette.slots.hook_graphic?.some((item) => item.clipId === "licensed-place-literal"));
    assert.ok(palette.authoringAnchors.every((anchor) => anchor.clipId !== "licensed-place-literal"));
    assert.doesNotMatch(exclusiveVisualPalettePrompt(palette), /Tokyo|licensed-place-literal/i);
  });

  it("exports a checklist driven by the unchanged contract mix and continuation rules", async () => {
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G09",
      angle: "personal source comparison",
      teachingPoint: "visible notes",
      feature: "approved product truth",
      candidateLoader: async ({ slot }) => {
        const official = slot === "product_bridge" || slot === "cta_card";
        const count = slot === "concept_visual" ? 2 : 1;
        if (official) {
          return [candidate({ clipId: `${slot}-checklist-1`, slot, official: true })];
        }
        return Array.from({ length: count }, (_, index) => authorableCandidate({
          clipId: `${slot}-checklist-${index + 1}`,
          slot,
          variant: slot === "hook_graphic" ? 0 : index + 1,
        }));
      },
    });
    assert.equal(palette.approved, true, palette.errors.join("\n"));

    const checklist = exclusiveVisualWriterChecklist([palette]);
    assert.match(checklist, /G09/);
    assert.match(checklist, /Line 1 is always hook_graphic-only and can never use AI/i);
    assert.match(checklist, /all 3 required anchors on 3 separate strong semantic gallery turns/i);
    assert.match(checklist, /copy all three mandatory_exact_words verbatim/i);
    assert.match(checklist, /at least 2 concrete semantic concept turns eligible for tailored AI stills/i);
    assert.match(checklist, /safety floor, never a target or ceiling/i);
    assert.match(checklist, /commonly 3-5 or more/i);
    assert.match(checklist, /Between every two AI concept turns, place a strongly matched semantic gallery turn/i);
    assert.match(checklist, /reaction continuation, official product turn, or CTA does not count/i);
    assert.match(checklist, /exactly one visual mode/i);
    assert.match(checklist, /privately label every turn G, A, C, PRODUCT, or CTA/i);
    assert.match(checklist, /G must contain at least three exact tags/i);
    assert.match(checklist, /keep a G turn between every pair of A turns/i);
    assert.match(checklist, /8-words-or-fewer reaction/i);
    assert.match(checklist, /creative object is absent from its same-Gxx palette/i);
    assert.match(checklist, /never place it on line 1/i);
    assert.match(checklist, /gallery anchor terms only to describe a present physical person, object, screen, or action/i);
    assert.match(checklist, /Never turn an anchor into a claim about what a post, screenshot, translation, chart, pattern, or source actually/i);
  });

  it("keeps the signed current plan dynamic and approves three, four, or five semantically required AI stills", async () => {
    const hook = authorableCandidate({ clipId: "dynamic-hook-anchor", slot: "hook_graphic", variant: 0 });
    const conceptOne = authorableCandidate({ clipId: "dynamic-concept-anchor-1", slot: "concept_visual", variant: 1 });
    const conceptTwo = authorableCandidate({ clipId: "dynamic-concept-anchor-2", slot: "concept_visual", variant: 2 });
    const gallerySeven = candidate({ clipId: "dynamic-gallery-seven", slot: "concept_visual" });
    gallerySeven.summary = "reader studies a printed page at a library table";
    gallerySeven.semanticTags = ["reader", "studies", "printed", "page", "library", "table"];
    const galleryTen = candidate({ clipId: "dynamic-gallery-ten", slot: "concept_visual" });
    galleryTen.summary = "person reads a notebook beside a desk lamp";
    galleryTen.semanticTags = ["person", "reads", "notebook", "desk", "lamp"];
    const anchors = [
      { slot: "hook_graphic" as const, clipId: hook.clipId, scene: hook.summary ?? "person reads a phone notification at night", matchTerms: ["person", "reads", "phone", "notification", "night"] },
      { slot: "concept_visual" as const, clipId: conceptOne.clipId, scene: conceptOne.summary ?? "analyst checks a chart on a desk monitor", matchTerms: ["analyst", "checks", "chart", "desk", "monitor"] },
      { slot: "concept_visual" as const, clipId: conceptTwo.clipId, scene: conceptTwo.summary ?? "writer compares notes beside a laptop screen", matchTerms: ["writer", "compares", "notes", "laptop", "screen"] },
    ];

    for (const expectedAiCount of [3, 4, 5]) {
      const lineEight = expectedAiCount >= 4
        ? "Peter: A wall of clocks melts around a silent microphone."
        : "Peter: Fair, I can slow down now.";
      const lineEleven = expectedAiCount >= 5
        ? "Stewie: A tiny door opens inside a giant keyboard."
        : "Stewie: Exactly, I trust my own judgment.";
      const script = [
        "Stewie: A person reads a phone notification at night.",
        "Peter: A glass maze hangs above a wooden chair.",
        "Stewie: An analyst checks a chart on a desk monitor.",
        "Peter: A paper bridge folds beside an office window.",
        "Stewie: A writer compares notes beside a laptop screen.",
        "Peter: A locked calendar floats above an empty chair.",
        "Stewie: A reader studies a printed page at a library table.",
        lineEight,
        "Stewie: That is why I use Dapital to keep market posts together while comparing them.",
        "Peter: A person reads a notebook beside a desk lamp.",
        lineEleven,
        "Peter: Comment ALPHA and I'll send you my checklist for reviewing market claims.",
      ].join("\n");
      const aiLines = new Set([2, 4, 6, ...(expectedAiCount >= 4 ? [8] : []), ...(expectedAiCount >= 5 ? [11] : [])]);
      const contract = await buildExclusiveVisualContract({
        companyId: "dapital",
        referenceId: "G09",
        authoringReferenceId: "G09",
        authoringAnchors: anchors,
        authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
        script,
        approvedCtaTokens: ["ALPHA"],
        candidateLoader: async ({ slot, segment }) => {
          if (slot === "product_bridge" || slot === "cta_card") {
            return [candidate({ clipId: `dynamic-${expectedAiCount}-${slot}`, slot, official: true })];
          }
          if (aiLines.has(segment.lineNumber) || slot === "reaction_meme") return [];
          const byLine = new Map<number, DapitalLibraryCandidateSummary>([
            [1, hook], [3, conceptOne], [5, conceptTwo], [7, gallerySeven], [10, galleryTen],
          ]);
          const item = byLine.get(segment.lineNumber);
          return item && item.slot === slot ? [item] : [];
        },
      });
      assert.equal(contract.approved, true, `${expectedAiCount}: ${contract.errors.join("\n")}`);
      assert.equal(contract.authoringPlanVersion, EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION);
      assert.deepEqual(
        contract.lines.filter((line) => line.allowAiConcept && line.assetIds.length === 0)
          .map((line) => line.lineNumber),
        [...aiLines],
      );
      assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", script), []);

      const elevenLine = script.split("\n").filter((_, index) => index !== 10).join("\n");
      const blocked = await buildExclusiveVisualContract({
        companyId: "dapital",
        referenceId: "G09",
        authoringReferenceId: "G09",
        authoringAnchors: anchors,
        authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
        script: elevenLine,
        approvedCtaTokens: ["ALPHA"],
        candidateLoader: async () => [],
      });
      assert.equal(blocked.approved, false);
      assert.match(blocked.errors.join(" "), /requires exactly 12 dialogue lines/i);
    }
  });

  it("recognizes attempt10 physical scenes without authorizing abstract lookalikes", () => {
    for (const text of [
      "You spun your chair away from the folded printout.",
      "The original wording was still on the folded page.",
      "You were reading the saved page slowly.",
    ]) {
      assert.equal(exclusiveVisualTextAllowsAiConcept(text), true, text);
    }
    for (const text of [
      "That was my turn.",
      "It remains a remote possibility.",
      "Check your judgment.",
      "That was a brief answer.",
      "I stand by my decision.",
      "That is the point.",
      "Keep an open mind.",
      "The claim still holds.",
      "I can show why.",
      "I face the truth.",
      "There is room for doubt.",
      "We are on the same page.",
      "The idea clicked.",
      "Walk me through it.",
      "It is your call.",
    ]) {
      assert.equal(exclusiveVisualTextAllowsAiConcept(text), false, text);
    }
  });

  it("makes the same-reference three-anchor authoring plan part of contract authority", async () => {
    const hookCandidate = authorableCandidate({
      clipId: "bound-hook-anchor",
      slot: "hook_graphic",
      variant: 0,
    });
    const conceptCandidates = [1, 2].map((variant) => authorableCandidate({
      clipId: `bound-concept-anchor-${variant}`,
      slot: "concept_visual",
      variant,
    }));
    const loader = async ({ slot, segment }: {
      slot: DapitalLibrarySlot;
      segment: PlannedSegment;
    }): Promise<DapitalLibraryCandidateSummary[]> => {
      if (slot === "hook_graphic") return [hookCandidate];
      if (slot === "concept_visual") {
        return [2, 5].includes(segment.lineNumber) ? [] : conceptCandidates;
      }
      if (slot === "product_bridge" || slot === "cta_card") {
        return [candidate({ clipId: `bound-${slot}`, slot, official: true })];
      }
      return [];
    };
    const palette = await buildExclusiveVisualPalette({
      companyId: "dapital",
      referenceId: "G09",
      angle: "a fictional source comparison",
      teachingPoint: "compare visible notes",
      feature: "approved product truth",
      candidateLoader: loader,
    });
    assert.equal(palette.approved, true, palette.errors.join("\n"));
    const [hook, conceptOne, conceptTwo] = palette.authoringAnchors;
    assert.ok(hook && conceptOne && conceptTwo);
    const anchorLine = (anchor: (typeof palette.authoringAnchors)[number]) =>
      `${anchor.matchTerms.join(" ")} fill the screen.`;
    const script = [
      `Stewie: ${anchorLine(hook)}`,
      "Peter: A glass maze hangs above the desk.",
      "Stewie: Wait.",
      `Peter: ${anchorLine(conceptOne)}`,
      "Stewie: A paper bridge floats beside the laptop.",
      "Peter: Fair.",
      "Stewie: Dapital keeps market posts together while I compare them.",
      "Peter: Exactly.",
      `Stewie: ${anchorLine(conceptTwo)}`,
      "Peter: Fine.",
      "Stewie: Comment ALPHA and I will send the review checklist.",
    ].join("\n");
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "G09",
      authoringReferenceId: palette.referenceId,
      authoringAnchors: palette.authoringAnchors,
      script,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: loader,
    });
    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.deepEqual(contract.authoringAnchors, palette.authoringAnchors);
    assert.deepEqual(contract.lines[0]?.assetIds, [hook.clipId]);
    assert.deepEqual(contract.lines[3]?.assetIds, [conceptOne.clipId]);
    assert.deepEqual(contract.lines[8]?.assetIds, [conceptTwo.clipId]);
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", script), []);

    const missingThirdScript = script.replace(
      anchorLine(conceptTwo),
      "A calendar floats above the desk.",
    );
    const missingThird = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "G09",
      authoringReferenceId: palette.referenceId,
      authoringAnchors: palette.authoringAnchors,
      script: missingThirdScript,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: loader,
    });
    assert.equal(missingThird.approved, false);
    assert.match(missingThird.errors.join(" "), /Required concept authoring anchor/i);
    assert.doesNotMatch(missingThird.errors.join(" "), /concept authoring anchor 3/i);

    const wrongReference = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "G10",
      authoringReferenceId: palette.referenceId,
      authoringAnchors: palette.authoringAnchors,
      script,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: loader,
    });
    assert.equal(wrongReference.approved, false);
    assert.match(wrongReference.errors.join(" "), /do not match the contract reference/i);

    const tampered = structuredClone(contract);
    tampered.lines[8]!.assetIds = ["different-gallery-clip"];
    assert.match(
      validateExclusiveVisualContractBinding(tampered, "dapital", script).join(" "),
      /authoring anchor 3 must own exactly one contract line/i,
    );
    const anchorRotationPool = structuredClone(contract);
    anchorRotationPool.lines[0]!.assetIds.push("fallback-gallery-clip");
    assert.match(
      validateExclusiveVisualContractBinding(anchorRotationPool, "dapital", script).join(" "),
      /authoring anchor 1 is not strongly bound to its required primary gallery line/i,
    );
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

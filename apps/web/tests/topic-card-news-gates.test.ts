import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type {
  DapitalLibraryCandidateSummary,
  DapitalLibrarySlot,
} from "../lib/dapitalBrollLibrary";
import { validateExclusiveBatchScript } from "../lib/exclusiveBatchQuality";
import { exclusiveProductionInventoryRowIssues } from "../lib/exclusiveProductionInventory";
import {
  ExclusiveRenderPreflightError,
  rebuildExclusiveRenderQualityContract,
} from "../lib/exclusiveRenderQuality";
import {
  buildExclusiveVisualContract,
  classifyExclusiveVisualExpectation,
  createExclusiveVisualContractAuthority,
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  exclusiveContractLineAllowsAiFallback,
  isTopicAuthoredExclusiveContract,
  validateExclusiveVisualContractBinding,
  type ExclusiveVisualContract,
} from "../lib/exclusiveVisualContract";
import {
  topicCardWriterAuthorityPrompt,
  validateProductionInventoryScript,
  validateStrictSourceFreeCanonicalCopy,
  validateStrictSourceFreeWriterSlots,
} from "../lib/scriptGeneration";
import {
  applyExclusiveTopicCardAssignments,
  buildExclusiveTopicAssignmentBrief,
  topicEditorialNumericIssues,
  validateTopicBoundScriptFacts,
  type ExclusiveTopicAssignmentBinding,
} from "../lib/topicCardAuthoring";
import type { TopicCard } from "../lib/topicCards/topicCardSchema";
import type { PlannedSegment } from "../lib/types";

/**
 * Operator decision 2026-08-01: a script authored from a harvested topic card
 * may state the real numbers, dates, and named companies of its story with no
 * receipt and no proof screenshot, and its news beats may be illustrated with
 * AI concept visuals. What must still fail: an invented number, a guaranteed
 * outcome, and defamatory attack framing. Evergreen scripts and the flag-off
 * path keep today's exact behaviour.
 */

// A real Cluely news beat: named real company + real percentage on line 1, an
// explicit "the report says" claim on line 5.
const CLUELY_NEWS_SCRIPT = [
  "Stewie: OpenAI told recruiters that 40 percent of its interview loops now happen on live video.",
  "Peter: So the camera watches you think, and your rehearsed opening dies around the second question.",
  "Stewie: I froze on a call last week and my notes were three tabs away.",
  "Peter: Scattered notes are useless when someone asks a follow up you never wrote down.",
  "Stewie: The report says recruiters flag long silences more than wrong answers now.",
  "Peter: Because silence reads as panic, and panic reads as someone who cannot think aloud.",
  "Stewie: So the whole game is having the right context in front of you instantly.",
  "Peter: Right, and you do not win that by memorizing forty pages the night before.",
  "Stewie: That is where Cluely keeps relevant live context organized while I answer.",
  "Peter: You get the line while she is still finishing the question, not afterwards.",
  "Stewie: My last call felt like a conversation instead of a memory test.",
  "Peter: Comment CALL and I'll send you the best way to hop on.",
].join("\n");

const CLUELY_NEWS_FACTS = [
  "OpenAI told recruiters that 40 percent of its interview loops now happen on live video",
  "The report says recruiters flag long silences more than wrong answers",
];

// Dapital carries the extra trading rails, so the same proof is repeated there:
// a named real exchange, a real percentage, and the capability word "leverage"
// that a real market story cannot avoid.
const DAPITAL_NEWS_SCRIPT = [
  "Stewie: Coinbase told users that 12 percent of listed tokens moved before the announcement reached my timeline.",
  "Peter: So the crowd reacted to a rumor, and the actual wording showed up hours later.",
  "Stewie: My group chat had four screenshots of that claim and none of the original post.",
  "Peter: A screenshot crops the part that explains what the sentence actually meant.",
  "Stewie: The report says most of that leverage unwound before anyone even read the filing.",
  "Peter: Panic travels faster than context, and your screenshots are panic with better resolution.",
  "Stewie: So I could not tell which version of the claim I was arguing about.",
  "Peter: Right, because the original wording was three forwards deep in someone else's chat.",
  "Stewie: Dapital helps me keep market posts together while I compare what they say.",
  "Peter: Now you read the original beside the screenshot instead of the loudest forward.",
  "Stewie: My last argument ended when the actual sentence disagreed with all four screenshots.",
  "Peter: Comment ALPHA and I'll send you the best way to hop on.",
].join("\n");

const DAPITAL_NEWS_FACTS = [
  "Coinbase told users that 12 percent of listed tokens moved before the announcement reached the timeline",
  "The report says most of that leverage unwound before anyone read the filing",
];

const RECEIPT_ISSUE =
  "source-free inventory contains an external fact, measured claim, or named source that requires a receipt";
const THIRD_PARTY_ISSUE =
  "source-free inventory mentions an unapproved third-party brand or named company";
const ATTACK_ISSUE =
  "inventory attacks or insults a named third party instead of discussing the receipted event neutrally";
const PROMISE_ISSUE =
  "source-free inventory promises the viewer a return, a guaranteed gain, or a universal success rate";

const CLUELY_TOPIC_ID = "topic-openai-interview-loops";
const UNHARVESTED_TOPIC_ID = "topic-i-made-this-up";

/* --------------------------------------------------------------------------
 * Persisted topic scope is a script-bound authority, not a rolling lookup into
 * today's discovery files. Enable the master flag for this file and explicitly
 * exercise the off path below.
 * ------------------------------------------------------------------------ */
let savedTopicCardsFlag: string | undefined;
let savedOperatorAuthSecret: string | undefined;

before(() => {
  savedTopicCardsFlag = process.env.PARKOURFORGE_TOPIC_CARDS;
  savedOperatorAuthSecret = process.env.OPERATOR_AUTH_SECRET;
  process.env.PARKOURFORGE_TOPIC_CARDS = "1";
  process.env.OPERATOR_AUTH_SECRET = "topic-card-authority-test-secret-32-chars";
});

after(() => {
  if (savedTopicCardsFlag === undefined) delete process.env.PARKOURFORGE_TOPIC_CARDS;
  else process.env.PARKOURFORGE_TOPIC_CARDS = savedTopicCardsFlag;
  if (savedOperatorAuthSecret === undefined) delete process.env.OPERATOR_AUTH_SECRET;
  else process.env.OPERATOR_AUTH_SECRET = savedOperatorAuthSecret;
});

function libraryCandidate(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
}): DapitalLibraryCandidateSummary {
  const official = params.slot === "product_bridge" || params.slot === "cta_card";
  return {
    clipId: `${params.slot}-${params.segment.lineNumber}`,
    slot: params.slot,
    mediaType: "video",
    score: 180,
    group: official ? "official_v1" : "approved_content",
    // Official candidate metadata stays brand-neutral so the official-capability
    // safety filter judges the asset, not the spoken line it is bound to.
    summary: official ? `Approved official ${params.slot} clip` : params.segment.text,
    semanticTags: official
      ? ["official", "brand"]
      : params.segment.text.toLowerCase().match(/[a-z0-9]+/g) ?? [],
    assetIntents: official ? ["official_product", "brand_asset"] : ["scene_visual"],
    memeCategories: [],
    hookUseCases: params.slot === "hook_graphic" ? ["opening_reaction"] : [],
    sourceManifest: "topic-card-news-fixture.yaml",
    rightsStatus: official ? "official_brand_content" : "stock_free_license",
    allowedUse: "production",
    qaStatus: "pass",
    approvalBasis: "clip_qa",
    librarySlotTypes: [params.slot],
  };
}

async function fullLibraryLoader(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
}): Promise<DapitalLibraryCandidateSummary[]> {
  return [libraryCandidate(params)];
}

/** Official product/CTA assets exist; the content gallery is empty, so every
 * news beat has to fall back to an AI concept still. */
async function officialOnlyLoader(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
}): Promise<DapitalLibraryCandidateSummary[]> {
  if (params.slot !== "product_bridge" && params.slot !== "cta_card") return [];
  return [libraryCandidate(params)];
}

function buildContract(params: {
  companyId: string;
  script: string;
  ctaTokens: readonly string[];
  topicScope?: { topicId: string; factClaims: readonly string[] };
  integrationStyle?: "receipt" | "cameo" | "punchline" | "none";
  sourceReceipts?: Parameters<typeof buildExclusiveVisualContract>[0]["sourceReceipts"];
  loader?: typeof fullLibraryLoader;
}): Promise<ExclusiveVisualContract> {
  return buildExclusiveVisualContract({
    companyId: params.companyId,
    referenceId: "G03",
    script: params.script,
    approvedCtaTokens: params.ctaTokens,
    authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
    ...(params.topicScope ? { topicScope: params.topicScope } : {}),
    ...(params.integrationStyle ? { integrationStyle: params.integrationStyle } : {}),
    ...(params.sourceReceipts ? { sourceReceipts: params.sourceReceipts } : {}),
    candidateLoader: params.loader ?? fullLibraryLoader,
  });
}

describe("topic-card news gates", () => {
  it("prefers a semantically matched news hook over a generic retention meme", async () => {
    const contract = await buildContract({
      companyId: "dapital",
      script: DAPITAL_NEWS_SCRIPT,
      ctaTokens: ["ALPHA"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: DAPITAL_NEWS_FACTS },
      loader: async (params) => {
        if (params.slot !== "hook_graphic") return fullLibraryLoader(params);
        const semantic = libraryCandidate(params);
        semantic.clipId = "news-hook-semantic";
        semantic.score = 120;
        const meme = libraryCandidate(params);
        meme.clipId = "generic-reaction-meme";
        meme.score = 200;
        meme.summary = "Man plays guitar while the crowd reacts";
        meme.semanticTags = ["guitar", "crowd", "reaction"];
        meme.memeCategories = ["shock"];
        meme.sourceManifest = "generic-meme-hook.yaml";
        return [meme, semantic];
      },
    });
    assert.equal(contract.approved, true, contract.errors.join("; "));
    assert.deepEqual(contract.lines[0].assetIds, ["news-hook-semantic"]);
  });

  it("uses an AI news hook instead of filling with a weakly related gallery clip", async () => {
    const contract = await buildContract({
      companyId: "dapital",
      script: DAPITAL_NEWS_SCRIPT,
      ctaTokens: ["ALPHA"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: DAPITAL_NEWS_FACTS },
      loader: async (params) => {
        if (params.slot !== "hook_graphic") return fullLibraryLoader(params);
        const weak = libraryCandidate(params);
        weak.clipId = "generic-interview-stock";
        weak.summary = "A person sits in an unrelated interview call";
        weak.semanticTags = ["person", "interview", "call"];
        weak.keywordOverlap = 1;
        weak.keywordCoverage = 0.1;
        weak.matchedKeywords = ["users"];
        return [weak];
      },
    });
    assert.equal(contract.approved, true, contract.errors.join("; "));
    assert.deepEqual(contract.lines[0].assetIds, []);
    assert.equal(exclusiveContractLineAllowsAiFallback(contract.lines[0]), true);
  });

  it("uses AI for a weakly related topic body clip instead of a lexical false positive", async () => {
    const contract = await buildContract({
      companyId: "dapital",
      script: DAPITAL_NEWS_SCRIPT,
      ctaTokens: ["ALPHA"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: DAPITAL_NEWS_FACTS },
      loader: async (params) => {
        if (params.slot === "product_bridge" || params.slot === "cta_card") {
          return fullLibraryLoader(params);
        }
        const weak = libraryCandidate(params);
        weak.clipId = `video-call-false-positive-${params.segment.lineNumber}`;
        weak.summary = "A laptop displays a generic video conference call";
        weak.semanticTags = ["meeting", "video_call", "screen"];
        weak.keywordOverlap = 1;
        weak.keywordCoverage = 0.16;
        weak.matchedKeywords = ["called"];
        return [weak];
      },
    });
    assert.equal(contract.approved, true, contract.errors.join("; "));
    const body = contract.lines.find((line) =>
      line.expectation === "semantic" &&
      line.slot !== "hook_graphic" &&
      !line.continuePreviousVisual
    );
    assert.ok(body);
    assert.deepEqual(body.assetIds, []);
    assert.equal(exclusiveContractLineAllowsAiFallback(body), true);
  });

  it("never reuses an official product asset as editorial news b-roll", async () => {
    const contentOnlyScript = CLUELY_NEWS_SCRIPT
      .replace(
        "Stewie: That is where Cluely keeps relevant live context organized while I answer.",
        "Stewie: That is why the strongest answer keeps the relevant context organized.",
      )
      .replace(
        "Peter: Comment CALL and I'll send you the best way to hop on.",
        "Peter: Which side wins, memorized answers or thinking out loud?",
      );
    const contract = await buildContract({
      companyId: "cluely",
      script: contentOnlyScript,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
      integrationStyle: "none",
      loader: async (params) => {
        const product = libraryCandidate(params);
        product.clipId = "cluely-official-ui-disguised-as-concept";
        product.rightsStatus = "user_supplied_approved";
        product.group = "official_ui";
        product.assetIntents = ["official_product", "brand_asset"];
        product.librarySlotTypes = [params.slot, "concept_visual"];
        return [product];
      },
    });
    assert.equal(contract.approved, true, contract.errors.join("; "));
    assert.ok(contract.lines.every((line) =>
      !line.assetIds.includes("cluely-official-ui-disguised-as-concept")
    ));
  });

  it("passes a card-sourced script naming a real company with a real number end to end", async () => {
    // Writer-slot and canonical-copy gates are untouched by the relaxation.
    assert.deepEqual(
      validateStrictSourceFreeWriterSlots("cluely", CLUELY_NEWS_SCRIPT, ["CALL"]),
      [],
    );
    assert.deepEqual(
      validateStrictSourceFreeCanonicalCopy("cluely", CLUELY_NEWS_SCRIPT, ["CALL"], true),
      [],
    );
    // Deterministic copy gates: no receipt issue, no third-party-name issue.
    assert.deepEqual(
      validateProductionInventoryScript("cluely", CLUELY_NEWS_SCRIPT, undefined, {
        topicSourced: true,
      }),
      [],
    );
    assert.deepEqual(
      validateExclusiveBatchScript("cluely", CLUELY_NEWS_SCRIPT, {
        allowReceiptedExternalFacts: true,
      }).errors,
      [],
    );
    // Retained rail #1: every number is proven against the card's FACTS.
    assert.deepEqual(
      validateTopicBoundScriptFacts(CLUELY_NEWS_SCRIPT, CLUELY_NEWS_FACTS),
      [],
    );

    const contract = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
    });
    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.equal(isTopicAuthoredExclusiveContract(contract), true);
    // No news line demands a receipt id or a proof asset any more.
    assert.ok(contract.lines.every((line) => line.expectation !== "literal_source"));
    assert.ok(contract.lines.every((line) => line.slot !== "proof_source"));
    assert.ok(contract.lines.every((line) => line.sourceReceiptId === undefined));
    // Product and CTA visuals keep their official-only hierarchy.
    const productLine = contract.lines.find((line) => line.lineNumber === 9);
    const ctaLine = contract.lines.find((line) => line.lineNumber === 12);
    assert.equal(productLine?.expectation, "official_product");
    assert.equal(productLine?.allowAiConcept, false);
    assert.deepEqual(productLine?.assetIds, ["product_bridge-9"]);
    assert.equal(ctaLine?.expectation, "cta");
    assert.equal(ctaLine?.allowAiConcept, false);
    assert.deepEqual(ctaLine?.assetIds, ["cta_card-12"]);

    // Binding and every boundary re-validation agree with the authoring scope.
    assert.deepEqual(
      validateExclusiveVisualContractBinding(contract, "cluely", CLUELY_NEWS_SCRIPT),
      [],
    );
    assert.deepEqual(
      validateProductionInventoryScript("cluely", CLUELY_NEWS_SCRIPT, contract),
      [],
    );
    assert.deepEqual(
      exclusiveProductionInventoryRowIssues("cluely", {
        number: 3,
        angle: "G03 — interview loops",
        script: CLUELY_NEWS_SCRIPT,
        qualityContract: contract,
      } as Parameters<typeof exclusiveProductionInventoryRowIssues>[1]),
      [],
    );

    // Render preflight: the rebuild must inherit the topic scope, not drop it.
    const rebuilt = await rebuildExclusiveRenderQualityContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      enableBroll: true,
      submittedContract: contract,
      candidateLoader: fullLibraryLoader,
    });
    assert.equal(rebuilt?.topicId, "topic-openai-interview-loops");
    assert.equal(rebuilt?.approved, true, rebuilt?.errors.join("\n"));
    assert.deepEqual(
      validateExclusiveVisualContractBinding(rebuilt!, "cluely", CLUELY_NEWS_SCRIPT),
      [],
    );
  });

  it("makes news beats AI-concept eligible so they still get a visual with an empty gallery", async () => {
    const contract = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
      loader: officialOnlyLoader,
    });
    assert.equal(contract.approved, true, contract.errors.join("\n"));
    // Line 1 carries the number, line 5 carries "the report says": both are the
    // literal beats the old gate rejected, and both now resolve to an AI still.
    for (const lineNumber of [1, 5]) {
      const line = contract.lines.find((item) => item.lineNumber === lineNumber);
      assert.equal(line?.expectation, "semantic", `line ${lineNumber}`);
      assert.equal(line?.allowAiConcept, true, `line ${lineNumber}`);
      assert.deepEqual(line?.assetIds, [], `line ${lineNumber}`);
      assert.equal(exclusiveContractLineAllowsAiFallback(line), true, `line ${lineNumber}`);
    }
    assert.equal(contract.lines.find((line) => line.lineNumber === 1)?.slot, "hook_graphic");
    assert.equal(contract.lines.find((line) => line.lineNumber === 5)?.slot, "concept_visual");
    assert.deepEqual(
      validateExclusiveVisualContractBinding(contract, "cluely", CLUELY_NEWS_SCRIPT),
      [],
    );
  });

  it("does not label a topic as receipt integration unless a spoken fact owns a real proof asset", async () => {
    const missingReceipt = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
      integrationStyle: "receipt",
    });
    assert.equal(missingReceipt.approved, false);
    assert.ok(missingReceipt.errors.some((issue) => /screenshot-grade source receipt/.test(issue)));
    assert.ok(validateExclusiveVisualContractBinding(
      missingReceipt,
      "cluely",
      CLUELY_NEWS_SCRIPT,
    ).some((issue) => /screenshot-grade source receipt/.test(issue)));

    const withReceipt = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
      integrationStyle: "receipt",
      sourceReceipts: [{
        receiptId: "f1",
        proofAssetId: "proof_source-1",
        claim: CLUELY_NEWS_FACTS[0]!,
      }],
      loader: async (params) => {
        const candidate = libraryCandidate(params);
        return params.slot === "proof_source"
          ? [{
              ...candidate,
              mediaType: "image",
              rightsStatus: "user_supplied_approved",
              assetIntents: ["source_screenshot"],
            }]
          : [candidate];
      },
    });
    assert.equal(withReceipt.approved, true, withReceipt.errors.join("\n"));
    const proofLine = withReceipt.lines.find((line) => line.lineNumber === 1);
    assert.equal(proofLine?.expectation, "literal_source");
    assert.equal(proofLine?.sourceReceiptId, "f1");
    assert.deepEqual(proofLine?.assetIds, ["proof_source-1"]);
  });

  it("still fails a number the card's FACTS never contained", () => {
    const invented = CLUELY_NEWS_SCRIPT.replace("40 percent", "73 percent");
    assert.match(
      validateTopicBoundScriptFacts(invented, CLUELY_NEWS_FACTS)[0] ?? "",
      /absent from its FACTS receipts: 73/,
    );
    // The unchanged original still passes, so the rail is the number and not
    // the sentence around it.
    assert.deepEqual(
      validateTopicBoundScriptFacts(CLUELY_NEWS_SCRIPT, CLUELY_NEWS_FACTS),
      [],
    );
  });

  it("still fails a guaranteed-return line inside a card-sourced script", () => {
    const guaranteed = DAPITAL_NEWS_SCRIPT.replace(
      "Peter: Now you read the original beside the screenshot instead of the loudest forward.",
      "Peter: Now you get guaranteed returns once you compare the original beside the screenshot.",
    );
    const issues = validateProductionInventoryScript("dapital", guaranteed, undefined, {
      topicSourced: true,
    });
    assert.ok(issues.some((issue) => /guaranteed \(profit\|returns/i.test(issue)), issues.join("\n"));
    assert.ok(
      issues.some((issue) => /deterministic guarantee/i.test(issue)),
      issues.join("\n"),
    );
    assert.deepEqual(
      validateExclusiveBatchScript("dapital", guaranteed, {
        allowReceiptedExternalFacts: true,
      }).errors,
      ["Script contains an unsafe or unsupported absolute claim."],
    );
    // The same script without the promise passes every one of those gates.
    assert.deepEqual(
      validateProductionInventoryScript("dapital", DAPITAL_NEWS_SCRIPT, undefined, {
        topicSourced: true,
      }),
      [],
    );
    assert.deepEqual(
      validateExclusiveBatchScript("dapital", DAPITAL_NEWS_SCRIPT, {
        allowReceiptedExternalFacts: true,
      }).errors,
      [],
    );
    assert.deepEqual(
      validateTopicBoundScriptFacts(DAPITAL_NEWS_SCRIPT, DAPITAL_NEWS_FACTS),
      [],
    );
  });

  it("distinguishes a negated guarantee from a promised Cluely outcome", () => {
    for (const line of [
      "Stewie: The rule aims to make identification easier, not guaranteed.",
      "Stewie: Nobody said identification was guaranteed.",
      "Stewie: This is no guaranteed force field against deception.",
    ]) {
      const issues = validateProductionInventoryScript("cluely", line, undefined, {
        topicSourced: true,
      });
      assert.ok(
        !issues.some((issue) => /guaranteed outcome/i.test(issue)),
        `${line}: ${issues.join(" | ")}`,
      );
    }
    assert.ok(
      validateProductionInventoryScript(
        "cluely",
        "Stewie: You are guaranteed to pass every interview.",
      ).some((issue) => /guaranteed outcome/i.test(issue)),
    );
  });

  it("still fails attack framing and a product capability claim on a card-sourced script", () => {
    const attack = DAPITAL_NEWS_SCRIPT.replace(
      "Peter: A screenshot crops the part that explains what the sentence actually meant.",
      "Peter: Coinbase is a scam and the screenshot crops what the sentence actually meant.",
    );
    assert.deepEqual(
      validateProductionInventoryScript("dapital", attack, undefined, { topicSourced: true }),
      ["inventory attacks or insults a named third party instead of discussing the receipted event neutrally"],
    );
    // The capability rail is narrowed to product-context sentences, not removed:
    // "leverage" in a market story passes, "verified positions" on the feed does not.
    const productClaim = DAPITAL_NEWS_SCRIPT.replace(
      "Peter: Now you read the original beside the screenshot instead of the loudest forward.",
      "Peter: Now the feed shows your verified positions beside every screenshot you saved.",
    );
    assert.ok(
      validateProductionInventoryScript("dapital", productClaim, undefined, { topicSourced: true })
        .some((issue) => /unsupported capability or performance claim/i.test(issue)),
    );
  });

  it("keeps an evergreen script byte-identical to today's fail-closed behaviour", async () => {
    // Same text, no topic provenance anywhere: every removed gate is still armed.
    assert.equal(
      classifyExclusiveVisualExpectation({
        companyId: "cluely",
        text: "Stewie: OpenAI told recruiters that 40 percent of its interview loops now happen on live video.",
        approvedCtaTokens: ["CALL"],
      }),
      "literal_source",
    );
    assert.deepEqual(
      validateProductionInventoryScript("cluely", CLUELY_NEWS_SCRIPT, undefined),
      [RECEIPT_ISSUE, THIRD_PARTY_ISSUE],
    );
    assert.deepEqual(
      validateProductionInventoryScript("dapital", DAPITAL_NEWS_SCRIPT, undefined),
      [
        RECEIPT_ISSUE,
        THIRD_PARTY_ISSUE,
        "source-free Dapital inventory contains an unsupported capability or performance claim",
      ],
    );
    // The batch-quality metric gate keeps its evergreen bite and loses it only
    // under the topic-card allowance.
    const percentSign = CLUELY_NEWS_SCRIPT.replace("40 percent", "40%");
    assert.ok(
      validateExclusiveBatchScript("cluely", percentSign).errors
        .some((issue) => /exact metric or performance claim without a per-script source receipt/i.test(issue)),
    );
    assert.deepEqual(
      validateExclusiveBatchScript("cluely", percentSign, {
        allowReceiptedExternalFacts: true,
      }).errors,
      [],
    );

    const evergreen = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
    });
    assert.equal(evergreen.approved, false);
    assert.equal(isTopicAuthoredExclusiveContract(evergreen), false);
    assert.ok(!("topicId" in evergreen));
    assert.deepEqual(evergreen.errors, [
      "Line 1 makes a literal external claim without a trusted source receipt.",
      "Line 1 has no real proof asset for its literal claim.",
      "Line 5 makes a literal external claim without a trusted source receipt.",
      "Line 5 has no real proof asset for its literal claim.",
    ]);
    assert.equal(evergreen.lines.find((line) => line.lineNumber === 1)?.slot, "proof_source");
    assert.equal(evergreen.lines.find((line) => line.lineNumber === 1)?.allowAiConcept, false);
  });

  it("stays a total no-op with PARKOURFORGE_TOPIC_CARDS unset", async () => {
    const saved = process.env.PARKOURFORGE_TOPIC_CARDS;
    delete process.env.PARKOURFORGE_TOPIC_CARDS;
    try {
      const assignments = [
        { number: 1, referenceId: "G01", brief: "G01: SCRIPT THESIS — legacy brief" },
      ];
      const result = await applyExclusiveTopicCardAssignments({
        companyId: "cluely",
        assignments,
      });
      // Object-identical assignments and zero bindings => topicBinding is always
      // undefined => topicId is never stamped => every branch above is dead.
      assert.equal(result.assignments, assignments);
      assert.equal(result.bindings.size, 0);
      assert.equal(
        topicCardWriterAuthorityPrompt(
          [{ id: "G01", brief: "b", number: 1 }],
          result.bindings,
        ),
        "",
      );
      const contract = await buildContract({
        companyId: "cluely",
        script: CLUELY_NEWS_SCRIPT,
        ctaTokens: ["CALL"],
        topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
      });
      assert.equal(contract.topicId, undefined);
      assert.equal(contract.topicScopeAuthority, undefined);
      assert.equal(contract.approved, false);
    } finally {
      if (saved === undefined) delete process.env.PARKOURFORGE_TOPIC_CARDS;
      else process.env.PARKOURFORGE_TOPIC_CARDS = saved;
    }
  });

  it("lifts the writer ban for a card-sourced Gxx even with no screenshot receipts", () => {
    const topic: ExclusiveTopicAssignmentBinding["topic"] = {
      topicId: CLUELY_TOPIC_ID,
      nicheFrame: "hiring",
      score: 82,
      receiptGrade: "text_only",
      receiptIds: [],
      receipts: [],
      factClaims: CLUELY_NEWS_FACTS,
      openingClaim: "OpenAI reports that live-video interview loops changed by 40 percent",
      mechanismClaim: "OpenAI reports a measured change in live-video interview loops",
      closingClaim: "Are live-video interviews useful or exhausting?",
    };
    const bindings = new Map<number, ExclusiveTopicAssignmentBinding>([
      [3, { integrationStyle: "receipt", hookFamily: "curiosity_gap", topic }],
    ]);
    const prompt = topicCardWriterAuthorityPrompt(
      [{ id: "G03", brief: "brief", number: 3 }],
      bindings,
    );
    assert.match(prompt, /TOPIC-CARD FACT AUTHORITY/);
    assert.match(prompt, /No source receipt, citation, or screenshot is required/i);
    assert.match(prompt, /MAY name the real company/i);
    // Retained rules stay in the same block.
    assert.match(prompt, /never call one a scam, fraud, or criminal/i);
    assert.match(prompt, /must stay within that same Gxx FACTS block/i);
    assert.match(prompt, /Preserve its complete written unit/i);
    assert.match(prompt, /\$5\.8 billion does not authorize 5/i);
    assert.match(prompt, /Use no number, ordinal, rank, duration, or count as comedy texture/i);
    assert.match(prompt, /taking a backseat, slowing, or declining never authorizes dead/i);
    assert.match(prompt, /weak seed generation cannot become a category-wide claim/i);
    assert.match(prompt, /mechanism paradox, or direct consequence grounded in its FACTS/i);
    assert.match(prompt, /HOOK-DEDUP REJECTION.*overrides the default number-first preference/i);
    assert.match(prompt, /state the exact receipted numbers in later turns/i);
    // With no receipts there is no exact proof screenshot to bind, so the
    // one-fact-per-turn splice rule is not claimed.
    assert.doesNotMatch(prompt, /one exact proof screenshot/i);
  });

  it("stops the narrative-grade brief from banning the numbers its own hook demands", () => {
    const card: TopicCard = {
      topic_id: "topic-openai-interview-loops",
      niche_frame: "hiring",
      score: 82,
      headline: "OpenAI moved most interview loops to live video",
      curiosity_seed: "40 percent of loops now happen on live video",
      comedy_axis: "Stewie rehearses for a camera that watches him think",
      mechanism: "recruiters read hesitation faster than they read answers",
      closer: "is live video fairer or just faster",
      facts: [
        {
          fact_id: "f1",
          claim: CLUELY_NEWS_FACTS[0]!,
          receipt_grade: "text_only",
          source_url: "https://example.test/openai-loops",
        },
      ],
    } as TopicCard;
    const brief = buildExclusiveTopicAssignmentBrief({
      companyId: "cluely",
      referenceId: "G03",
      topic: card,
      integrationStyle: "receipt",
    });
    assert.doesNotMatch(brief, /narrative-grade/);
    assert.doesNotMatch(brief, /do NOT state literal numbers/);
    assert.match(brief, /may be stated literally/);
    assert.match(brief, /never invent, round, or extend a stat/);
    assert.match(brief, /Copy numeric tokens with their original digits and punctuation/);
    assert.match(brief, /288% and \$2\.03 billion/);
    assert.match(brief, /Preserve the complete unit/);
    assert.match(brief, /\$5\.8 billion does not authorize 5/i);
    assert.match(brief, /scan every digit and number word/i);
    assert.match(brief, /taking a backseat, slowing, or declining never authorizes dead/i);
    assert.match(brief, /never turn a narrow failure/);
    assert.doesNotMatch(brief, /\[receipt:/);
    // Retained floor.
    assert.match(brief, /no guaranteed or promised outcomes/i);
    assert.match(brief, /never call a real company or person a scam/i);
  });
});

/* ==========================================================================
 * Adversarial review 2026-08-01. Every string below is an EXACT escape the
 * review demonstrated shipping through the news relaxations. Each one is
 * pinned failing here so the three floors the operator kept — no fabricated
 * numbers, no defamation, no return promises — cannot silently reopen.
 * ======================================================================== */

describe("news floors: fabricated numbers", () => {
  const CARD_FACTS = ["12 percent of listed tokens moved before the announcement"];

  it("rejects a magnitude swap that reuses an allowed digit", () => {
    // "12 percent of listed tokens" must NOT authorize "12 billion dollars".
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: Coinbase told users that 12 billion dollars moved before the announcement.",
        CARD_FACTS,
      ).some((issue) => /unit or magnitude the FACTS never used: 12 billion/.test(issue)),
    );
    // ...nor "12 million users".
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: Coinbase told users that 12 million users moved before the announcement.",
        CARD_FACTS,
      ).some((issue) => /unit or magnitude the FACTS never used: 12 million/.test(issue)),
    );
  });

  it("rejects a spelled-out statistic in a script that contains zero digits", () => {
    const spelled = [
      "Stewie: Bloomberg reported that nine out of ten candidates freeze on the follow up question.",
      "Stewie: The study says half of all recruiters now reject silence before wrong answers.",
      "Peter: You double your money before the next filing even lands.",
      "Stewie: OpenAI told recruiters that forty percent of interview loops happen on live video.",
    ];
    for (const line of spelled) {
      assert.ok(
        validateTopicBoundScriptFacts(line, CARD_FACTS).length > 0,
        `spelled-out numeric claim slipped through: ${line}`,
      );
    }
  });

  it("rejects compound cardinals, fraction numerators, and unit swaps", () => {
    const attacks: Array<{ facts: string[]; line: string }> = [
      {
        facts: ["5 percent of users left"],
        line: "Stewie: The report says twenty-five percent of users left.",
      },
      {
        facts: ["12 percent of users left"],
        line: "Stewie: The report says ninety per cent of users left.",
      },
      {
        facts: ["A quarter of users left"],
        line: "Stewie: The report says three quarters of users left.",
      },
      {
        facts: ["The loss was $12"],
        line: "Stewie: The loss was £12.",
      },
      {
        facts: ["Inflation rose 12 percent this month"],
        line: "Stewie: Inflation rose 12 percentage points this month.",
      },
    ];
    for (const attack of attacks) {
      assert.ok(
        validateTopicBoundScriptFacts(attack.line, attack.facts).length > 0,
        `numeric paraphrase slipped through: ${attack.line}`,
      );
    }
  });

  it("passes equivalent compound and unit-preserving restatements", () => {
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: The report says twenty-five percent of users left.",
        ["25 percent of users left"],
      ),
      [],
    );
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: The loss reached twelve million dollars.",
        ["The loss reached $12 million"],
      ),
      [],
    );
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: PONS dropped twenty-six point seven percent after the listing.",
        ["PONS dropped -26.7% after the listing"],
      ),
      [],
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: PONS rose twenty-six point seven percent after the listing.",
        ["PONS dropped -26.7% after the listing"],
      ).some((issue) => /drops or reverses.*direction/.test(issue)),
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: PONS made a twenty-six point seven percent move after the listing.",
        ["PONS dropped -26.7% after the listing"],
      ).some((issue) => /drops or reverses.*direction/.test(issue)),
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: PONS dropped twenty-six point eight percent after the listing.",
        ["PONS dropped -26.7% after the listing"],
      ).some((issue) => /numbers absent/.test(issue)),
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: PONS lost twenty-six point seven billion dollars after the listing.",
        ["PONS dropped -26.7% after the listing"],
      ).some((issue) => /unit or magnitude/.test(issue)),
    );
  });

  it("passes the production cold-wallet facts without authorizing unit or object swaps", () => {
    const facts = [
      "CoinDesk reports: How bitcoin cold wallets lost $70 million in an attack that never touched the devices",
      "The attacker exploited weak private keys to sweep more than 1,000 BTC from nearly 1,200 wallets on the Bitcoin blockchain.",
    ];
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: Seventy million bucks vanished from nearly 1,200 cold wallets without anyone touching the devices.",
        facts,
      ),
      [],
    );
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: Seventy million bucks vanished from nearly twelve hundred cold wallets.",
        facts,
      ),
      [],
    );
    // Currency omission is not equivalent: the prompt must teach the writer
    // to retain "dollars" instead of weakening this deterministic rail.
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: Seventy million vanished from nearly twelve hundred cold wallets.",
        facts,
      ).some((issue) => /unit or magnitude/.test(issue)),
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: Seventy billion bucks vanished from nearly 1,200 cold wallets.",
        facts,
      ).length > 0,
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: Seventy million lawsuits landed on nearly 1,200 exchanges.",
        facts,
      ).length > 0,
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: 1,200 million wallets vanished.",
        facts,
      ).length > 0,
    );
  });

  it("preserves numeric qualifiers instead of turning estimates and bounds into exact facts", () => {
    const qualifiedFacts = [
      "The attacker swept more than 1,000 BTC from nearly 1,200 wallets while about 40 exchanges watched.",
    ];
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: The attacker swept over 1,000 BTC from almost 1,200 wallets while roughly 40 exchanges watched.",
        qualifiedFacts,
      ),
      [],
    );
    for (const line of [
      "Stewie: The attacker swept 1,000 BTC from nearly 1,200 wallets while about 40 exchanges watched.",
      "Stewie: The attacker swept more than 1,000 BTC from 1,200 wallets while about 40 exchanges watched.",
      "Stewie: The attacker swept more than 1,000 BTC from nearly 1,200 wallets while 40 exchanges watched.",
    ]) {
      assert.ok(
        validateTopicBoundScriptFacts(line, qualifiedFacts)
          .some((issue) => /drops or changes a FACTS numeric qualifier/.test(issue)),
        `numeric qualifier slipped through: ${line}`,
      );
    }
  });

  it("rejects an allowed number attached to something the FACTS never counted", () => {
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: The filing lists 12 lawsuits from the same week.",
        CARD_FACTS,
      ).length > 0,
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: Coinbase tokens moved before a filing listed 12 lawsuits.",
        ["Coinbase said 12 tokens moved before the announcement."],
      ).some((issue) => /attaches a FACTS number/.test(issue)),
    );
  });

  it("still passes the real card numbers and ordinary scene counts", () => {
    // The exact fact, restated and lightly rephrased.
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: Coinbase told users that 12 percent of listed tokens moved before the announcement.",
        CARD_FACTS,
      ),
      [],
    );
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: 12 percent of the listed tokens had already moved.",
        CARD_FACTS,
      ),
      [],
    );
    // Scene narration is not a statistic: the rail must not ban ordinary speech.
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: My group chat had four screenshots and none of the original post.",
        CARD_FACTS,
      ),
      [],
    );
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Peter: You do not win that by memorizing forty pages the night before.",
        CARD_FACTS,
      ),
      [],
    );
    // And the full fixture scripts still pass end to end.
    assert.deepEqual(validateTopicBoundScriptFacts(CLUELY_NEWS_SCRIPT, CLUELY_NEWS_FACTS), []);
    assert.deepEqual(validateTopicBoundScriptFacts(DAPITAL_NEWS_SCRIPT, DAPITAL_NEWS_FACTS), []);
  });

  it("keeps adjacent numeric claims from stealing each other's units", () => {
    const facts = [
      "Driven by demand for AI capacity, AMD data center revenue reached $6.7 billion, jumping 107 percent from the year before.",
    ];
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: AMD data center revenue reached $6.7 billion, jumping 107 percent from the year before.",
        facts,
      ),
      [],
    );
    assert.ok(
      validateTopicBoundScriptFacts(
        "Stewie: AMD data center revenue reached $6.7 percent, jumping 107 percent from the year before.",
        facts,
      ).some((issue) => /unit or magnitude/.test(issue)),
    );
  });

  it("accepts the production AMD card when its receipt carries the subject across sentences", () => {
    const card = {
      topic_id: "cluely-2026-08-05-01",
      headline: "AMD's AI boom is pushing gaming into the backseat.",
      score: 0.91,
      curiosity_seed: "AMD's data center revenue reached $6.7 billion, jumping 107 percent from the year before.",
      comedy_axis: "Peter declares gaming extinct; Stewie corrects him using the receipt.",
      mechanism: "Demand for AI capacity pushed AMD's data center revenue to $6.7 billion, up 107 percent from the year before.",
      closer: "AI capacity boom or gaming taking a backseat: which story matters more for AMD?",
      niche_frame: "ai-tech infrastructure versus gaming",
      facts: [{
        fact_id: "f-amd",
        claim: "The Verge reports: AMD's data center business is booming while gaming takes a backseat",
        excerpt: "Driven by demand for AI capacity, AMD's data center revenue more than doubled year-over-year in its latest earnings report, reaching $6.7 billion. That's up from $5.8 billion in Q1, and jumping 107 percent from the year before.",
        source_url: "https://example.test/amd",
        receipt_grade: "text_only",
      }],
    } as TopicCard;
    assert.deepEqual(topicEditorialNumericIssues(card), []);
  });

  it("quarantines the production reverse-split card whose comedy inverts the receipted ratio", () => {
    const card = {
      topic_id: "dapital-2026-08-05-01",
      headline: "BlackRock's Ethereum ETF is turning every 3 shares into 1.",
      score: 0.9,
      curiosity_seed: "BlackRock's spot Ethereum ETF will undergo a 1-for-3 reverse share split.",
      comedy_axis: "Peter thinks BlackRock is giving investors three ETHA shares for the price of one; Stewie corrects him: every three shares become one.",
      mechanism: "A reverse split consolidates every three ETHA shares into one, increasing the fund's per-share net asset value.",
      closer: "Is BlackRock's 1-for-3 ETHA reverse split helpful transparency or bureaucratic overkill?",
      niche_frame: "crypto: ETF share mechanics",
      facts: [{
        fact_id: "f-etha",
        claim: "BlackRock's spot Ethereum ETF will undergo a 1-for-3 reverse share split in October.",
        excerpt: "The split will consolidate every three ETHA shares into one, increasing the fund's per-share net asset value.",
        source_url: "https://example.test/etha",
        receipt_grade: "text_only",
      }],
    } as TopicCard;
    const issues = topicEditorialNumericIssues(card);
    assert.ok(issues.some((issue) => /comedy axis invents a free-share or price-of-one promotional ratio absent from FACTS/i.test(issue)));
  });

  it("forbids unreceipted factual counts without blocking fictional character texture", () => {
    const noNumberFacts = ["AWS allows Superblocks to run inside customers' private clouds."];
    for (const line of [
      "Peter: Three companies changed their policy.",
      "Peter: The app requires two models.",
      "Stewie: The second interview used another rule.",
      "Stewie: 4 users opened the chatbot.",
    ]) {
      assert.ok(validateTopicBoundScriptFacts(
        line,
        noNumberFacts,
        { forbidUnreceiptedPlainCounts: true },
      ).some((issue) => /counts absent from its FACTS/.test(issue)));
    }
    for (const line of [
      "Peter: You did that to your last three relationships.",
      "Stewie: This is my second bad answer.",
      "Stewie: I opened 4 tabs before the call.",
      "Peter: Somehow I am the one sweating.",
      "Peter: The app separates from one underlying model.",
    ]) {
      assert.deepEqual(validateTopicBoundScriptFacts(
        line,
        noNumberFacts,
        { forbidUnreceiptedPlainCounts: true },
      ), []);
    }
    assert.deepEqual(validateTopicBoundScriptFacts(
      "Stewie: The source says this was the first trip.",
      ["The source reports the first-ever brand trip."],
      { forbidUnreceiptedPlainCounts: true },
    ), []);
    assert.deepEqual(validateTopicBoundScriptFacts(
      "Peter: The second she asks, your screen has the context ready.",
      noNumberFacts,
      { forbidUnreceiptedPlainCounts: true },
    ), []);
    assert.deepEqual(validateTopicBoundScriptFacts(
      "Peter: You fold the second someone says AWS.",
      noNumberFacts,
      { forbidUnreceiptedPlainCounts: true },
    ), []);
  });
});

describe("news floors: named-entity defamation", () => {
  const TOPIC_OPTIONS = {
    topicSourced: true,
    topicFactClaims: [
      "Hyperliquid, Tether, Kraken, MicroStrategy, HireVue and Anthropic all filed on Tuesday",
    ],
  } as const;

  /** Not one of these names is on the 33-name allowlist the old attack check
   * keyed on, so every one of them shipped. */
  const OFF_ALLOWLIST_SCAM_CALLS = [
    "Stewie: Hyperliquid is a scam and everyone in that group chat knows it.",
    "Stewie: Tether is a scam and everyone in that group chat knows it.",
    "Stewie: Kraken is a scam and everyone in that group chat knows it.",
    "Stewie: MicroStrategy is a scam and everyone in that group chat knows it.",
    "Stewie: HireVue is a scam and everyone in that group chat knows it.",
    "Stewie: Anthropic is a scam and everyone in that group chat knows it.",
  ];

  /** The attack vocabulary the review found missing. */
  const MISSING_VOCABULARY = [
    "Stewie: Tether is a ponzi and the filing barely mentions it.",
    "Peter: The whole Hyperliquid grift depends on nobody reading the filing.",
    "Peter: Kraken is rigged, which is why the wick printed at midnight.",
    "Peter: MicroStrategy lied about the reserve numbers in that filing.",
    "Peter: HireVue robbed those candidates of a fair shot.",
    "Peter: Tether stole from the people who trusted the peg.",
    "Peter: Anthropic laundered the whole story through a press release.",
    "Peter: Hyperliquid cooked the books before the announcement landed.",
    "Peter: Kraken is a sham built on one screenshot.",
    "Peter: Tether is fake and the attestation is fake too.",
    "Peter: MicroStrategy is a con and the filing proves it.",
    "Peter: HireVue swindled everyone who sat through that loop.",
    "Peter: Tether, despite multiple public filings and repeated denials, is a scam.",
    "Peter: A ponzi run by Tether published another attestation.",
    "Peter: Tether creatively cooked the books before the report landed.",
    "Peter: Tether falsified its reserve figures before the report landed.",
    "Peter: Tether misled every investor who read the filing.",
    "Peter: What a scam Tether turned out to be.",
    "Peter: Anthropic runs a ponzi behind the press release.",
    "Peter: Tether operates a pyramid scheme through that filing.",
    "Peter: Hyperliquid allegedly manages a scam from the trading desk.",
  ];

  for (const line of [...OFF_ALLOWLIST_SCAM_CALLS, ...MISSING_VOCABULARY]) {
    it(`fails defamation regardless of the allowlist: ${line.slice(8, 48)}`, () => {
      for (const companyId of ["dapital", "cluely"]) {
        assert.ok(
          validateProductionInventoryScript(companyId, line, undefined, TOPIC_OPTIONS)
            .includes(ATTACK_ISSUE),
          `${companyId} shipped defamation: ${line}`,
        );
      }
    });
  }

  it("still passes neutral factual reporting and comedy about the event", () => {
    const passing = [
      // Neutral reporting, including reporting that a crime happened.
      "Stewie: Coinbase told users that 12 percent of listed tokens moved before the announcement.",
      "Peter: Coinbase said regulators are reviewing whether anyone stole customer funds.",
      "Stewie: The lawsuit accuses the exchange of misreporting reserves.",
      "Stewie: Tether published a new attestation on Tuesday morning.",
      "Stewie: OpenAI told recruiters that 40 percent of its interview loops happen on live video.",
      "Stewie: Coinbase runs a fraud detection program for customer accounts.",
      // Comedy about the EVENT, and cast banter, both stay legal.
      "Peter: Panic travels faster than context, and your screenshots are panic with better resolution.",
      "Peter: A screenshot crops the part that explains what the sentence actually meant.",
      "Peter: You are being an idiot about this, and I say that with love.",
    ];
    for (const line of passing) {
      for (const companyId of ["dapital", "cluely"]) {
        assert.ok(
          !validateProductionInventoryScript(companyId, line, undefined, TOPIC_OPTIONS)
            .includes(ATTACK_ISSUE),
          `${companyId} false-positived on neutral copy: ${line}`,
        );
      }
    }
    // And the whole fixture scripts stay clean.
    assert.ok(
      !validateProductionInventoryScript("cluely", CLUELY_NEWS_SCRIPT, undefined, { topicSourced: true })
        .includes(ATTACK_ISSUE),
    );
    assert.ok(
      !validateProductionInventoryScript("dapital", DAPITAL_NEWS_SCRIPT, undefined, { topicSourced: true })
        .includes(ATTACK_ISSUE),
    );
  });

  it("keeps the defamation rail armed on evergreen scripts too", () => {
    // No topic scope at all: the attack check is a floor, not a topic knob.
    assert.ok(
      validateProductionInventoryScript(
        "cluely",
        "Stewie: HireVue is a scam and everyone in that group chat knows it.",
        undefined,
      ).includes(ATTACK_ISSUE),
    );
  });
});

describe("news floors: return promises", () => {
  /** Every one of these contains no "guarantee", no "risk-free", and no verb
   * from the old certainty list, so all four shipped. */
  const PROMISES = [
    "Peter: You will double your money before the next filing.",
    "Peter: You print money every single time.",
    "Peter: Everyone walked away richer, with no exceptions.",
    "Peter: It pays for itself in a week, every week, without fail.",
    "Peter: Your money doubles after using it.",
    "Peter: Your portfolio grows every week.",
    "Peter: You leave richer after each trade.",
    "Peter: You'll come away wealthier after this.",
    "Peter: The result is a fatter wallet every single time.",
    "Peter: The job is yours after every interview.",
    "Peter: Do this and retire rich.",
    "Peter: This turns one hundred dollars into two hundred dollars.",
  ];

  for (const line of PROMISES) {
    it(`fails the promise for both brands: ${line.slice(7, 47)}`, () => {
      for (const companyId of ["dapital", "cluely"]) {
        assert.ok(
          validateProductionInventoryScript(companyId, line, undefined, { topicSourced: true })
            .includes(PROMISE_ISSUE),
          `${companyId} shipped a return promise: ${line}`,
        );
      }
    });
  }

  it("fails the same promises inside a full script at the batch-quality gate", () => {
    for (const [companyId, base] of [
      ["dapital", DAPITAL_NEWS_SCRIPT],
      ["cluely", CLUELY_NEWS_SCRIPT],
    ] as const) {
      for (const promise of PROMISES) {
        const spoken = promise.replace(/^Peter: /, "");
        const script = base
          .split("\n")
          .map((line, index) => (index === 9 ? `Peter: ${spoken}` : line))
          .join("\n");
        assert.ok(
          validateExclusiveBatchScript(companyId, script, { allowReceiptedExternalFacts: true })
            .errors.includes("Script contains an unsafe or unsupported absolute claim."),
          `${companyId} batch gate missed: ${spoken}`,
        );
      }
    }
  });

  it("still passes ordinary copy that merely mentions time or outcome", () => {
    const passing = [
      "Stewie: My last call felt like a conversation instead of a memory test.",
      "Peter: You get the line while she is still finishing the question, not afterwards.",
      "Stewie: I check the original post every single time before I argue.",
      "Peter: Now you read the original beside the screenshot instead of the loudest forward.",
    ];
    for (const line of passing) {
      for (const companyId of ["dapital", "cluely"]) {
        assert.ok(
          !validateProductionInventoryScript(companyId, line, undefined, { topicSourced: true })
            .includes(PROMISE_ISSUE),
          `${companyId} false-positived on: ${line}`,
        );
      }
    }
    assert.deepEqual(
      validateExclusiveBatchScript("dapital", DAPITAL_NEWS_SCRIPT, { allowReceiptedExternalFacts: true }).errors,
      [],
    );
    assert.deepEqual(
      validateExclusiveBatchScript("cluely", CLUELY_NEWS_SCRIPT, { allowReceiptedExternalFacts: true }).errors,
      [],
    );
  });
});

describe("news floors: the topic scope key must be earned", () => {
  it("gives a bare caller-supplied topicId none of the news relaxations", async () => {
    const evergreen = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
    });
    // Both invented and genuine ids are inert without the script-bound scope
    // authority issued during authoring.
    const forged = { ...evergreen, topicId: CLUELY_TOPIC_ID } as ExclusiveVisualContract;
    assert.equal(isTopicAuthoredExclusiveContract(forged), false);
    assert.equal(forged.approved, false);
    assert.ok(validateExclusiveVisualContractBinding(forged, "cluely", CLUELY_NEWS_SCRIPT)
      .some((issue) => /topic scope authority/.test(issue)));
  });

  it("rejects tampering with an issued authority's id, facts, or script hash", async () => {
    const genuine = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
    });
    assert.equal(isTopicAuthoredExclusiveContract(genuine), true);
    const forgedRow = { ...genuine, topicId: UNHARVESTED_TOPIC_ID } as ExclusiveVisualContract;
    assert.equal(isTopicAuthoredExclusiveContract(forgedRow), false);
    assert.ok(
      validateExclusiveVisualContractBinding(forgedRow, "cluely", CLUELY_NEWS_SCRIPT).length > 0,
    );
    assert.ok(
      exclusiveProductionInventoryRowIssues("cluely", {
        number: 3,
        angle: "G03 — interview loops",
        script: CLUELY_NEWS_SCRIPT,
        qualityContract: forgedRow,
      } as Parameters<typeof exclusiveProductionInventoryRowIssues>[1]).length > 0,
    );

    const forgedFacts = {
      ...genuine,
      topicScopeAuthority: {
        ...genuine.topicScopeAuthority!,
        factClaims: ["The fabricated claim says 90 percent."],
      },
    } as ExclusiveVisualContract;
    assert.equal(isTopicAuthoredExclusiveContract(forgedFacts), false);

    const publicHashForgery = {
      ...forgedFacts,
      topicScopeAuthority: {
        ...forgedFacts.topicScopeAuthority!,
        digest: createHash("sha256").update(JSON.stringify({
          version: forgedFacts.topicScopeAuthority!.version,
          companyId: forgedFacts.topicScopeAuthority!.companyId,
          topicId: forgedFacts.topicScopeAuthority!.topicId,
          scriptSha256: forgedFacts.topicScopeAuthority!.scriptSha256,
          factClaims: forgedFacts.topicScopeAuthority!.factClaims,
        })).digest("hex"),
      },
    } as ExclusiveVisualContract;
    assert.equal(isTopicAuthoredExclusiveContract(publicHashForgery), false);

    const forgedScriptHash = {
      ...genuine,
      scriptSha256: "0".repeat(64),
    } as ExclusiveVisualContract;
    assert.equal(isTopicAuthoredExclusiveContract(forgedScriptHash), false);
  });

  it("does not let one company borrow another company's harvested topic id", async () => {
    const genuine = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
    });
    assert.equal(
      isTopicAuthoredExclusiveContract({ ...genuine, companyId: "dapital" }),
      false,
    );
    // A company with no topic lane at all never resolves either.
    assert.equal(
      isTopicAuthoredExclusiveContract({ ...genuine, companyId: "someoneelse" }),
      false,
    );
  });

  it("survives card rotation but obeys the master kill switch and signing secret", async () => {
    const genuine = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
    });
    const savedCardsDir = process.env.PARKOURFORGE_TOPIC_CARDS_DIR;
    const savedFlag = process.env.PARKOURFORGE_TOPIC_CARDS;
    const savedSecret = process.env.OPERATOR_AUTH_SECRET;
    process.env.PARKOURFORGE_TOPIC_CARDS_DIR = "/cards/that/rotated/away";
    try {
      process.env.PARKOURFORGE_TOPIC_CARDS = "1";
      assert.equal(isTopicAuthoredExclusiveContract(genuine), true);
      delete process.env.PARKOURFORGE_TOPIC_CARDS;
      assert.equal(isTopicAuthoredExclusiveContract(genuine), false);
      process.env.PARKOURFORGE_TOPIC_CARDS = "1";
      delete process.env.OPERATOR_AUTH_SECRET;
      assert.equal(isTopicAuthoredExclusiveContract(genuine), false);
    } finally {
      if (savedFlag === undefined) delete process.env.PARKOURFORGE_TOPIC_CARDS;
      else process.env.PARKOURFORGE_TOPIC_CARDS = savedFlag;
      if (savedSecret === undefined) delete process.env.OPERATOR_AUTH_SECRET;
      else process.env.OPERATOR_AUTH_SECRET = savedSecret;
      if (savedCardsDir === undefined) delete process.env.PARKOURFORGE_TOPIC_CARDS_DIR;
      else process.env.PARKOURFORGE_TOPIC_CARDS_DIR = savedCardsDir;
    }
    assert.equal(isTopicAuthoredExclusiveContract(genuine), true);
  });

  it("carries the full topic attribution through the render-time rebuild", async () => {
    const authored = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
    });
    const submittedContract: ExclusiveVisualContract = {
      ...authored,
      hookFamily: "curiosity_gap",
      topicNicheFrame: "hiring",
      topicScore: 0.82,
    };
    const rebuilt = await rebuildExclusiveRenderQualityContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      enableBroll: true,
      submittedContract,
      candidateLoader: fullLibraryLoader,
    });
    assert.equal(rebuilt?.topicId, CLUELY_TOPIC_ID);
    assert.equal(rebuilt?.hookFamily, "curiosity_gap");
    assert.equal(rebuilt?.topicNicheFrame, "hiring");
    assert.equal(rebuilt?.topicScore, 0.82);
  });

  it("rechecks FACTS when segment repair edits a topic-authored script", async () => {
    const authored = await buildContract({
      companyId: "cluely",
      script: CLUELY_NEWS_SCRIPT,
      ctaTokens: ["CALL"],
      topicScope: { topicId: CLUELY_TOPIC_ID, factClaims: CLUELY_NEWS_FACTS },
    });
    const invented = CLUELY_NEWS_SCRIPT.replace("40 percent", "90 percent");
    await assert.rejects(
      rebuildExclusiveRenderQualityContract({
        companyId: "cluely",
        script: invented,
        enableBroll: true,
        authoringAuthority: createExclusiveVisualContractAuthority(authored),
        candidateLoader: fullLibraryLoader,
      }),
      (error: unknown) => error instanceof ExclusiveRenderPreflightError &&
        error.issues.some((issue) => /90 percent/.test(issue)),
    );
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  DapitalLibraryCandidateSummary,
  DapitalLibrarySlot,
} from "../lib/dapitalBrollLibrary";
import {
  exclusiveGoldenCorpus,
  exclusiveGoldenCorpusHealth,
  exclusiveGoldenProductionAngleBrief,
  exclusiveGoldenReferencePrompt,
  exclusiveGoldenStructurePrompt,
} from "../lib/exclusiveGoldenCorpus";
import { sourceFreeInventoryLexicalIssues } from "../lib/exclusiveSourceFreeLexical";
import {
  buildExclusiveVisualContract,
  buildExclusiveVisualPalette,
  classifyExclusiveVisualExpectation,
  isExclusiveVisualContract,
  validateExclusiveVisualContractBinding,
} from "../lib/exclusiveVisualContract";

function candidate(
  slot: DapitalLibrarySlot,
  overrides: Partial<DapitalLibraryCandidateSummary> = {},
): DapitalLibraryCandidateSummary {
  const official = slot === "product_bridge" || slot === "cta_card";
  return {
    clipId: `${slot}-approved`,
    slot,
    mediaType: "video",
    score: 90,
    group: official ? "official_product_ui" : "approved_content",
    summary: `Approved ${slot} visual`,
    semanticTags: ["official", "product_ui", slot],
    assetIntents: official ? ["official", "product_ui", "screen_recording"] : ["scene_visual"],
    memeCategories: [],
    hookUseCases: ["opening_reaction"],
    sourceManifest: "quality-contract-fixture.yaml",
    rightsStatus: official ? "official_brand_content" : "stock_free_license",
    allowedUse: "production",
    qaStatus: "pass",
    approvalBasis: "clip_qa",
    librarySlotTypes: [slot],
    ...overrides,
  };
}

const fullyApprovedLoader = async ({
  slot,
  segment,
}: {
  slot: DapitalLibrarySlot;
  segment: { lineNumber: number; text: string };
}) => [candidate(slot, {
  clipId: `${slot}-${segment.lineNumber}-approved`,
  summary: segment.text,
})];

describe("exclusive golden corpora", () => {
  it("keeps both complete 60-script positive-reference sets available", () => {
    assert.deepEqual(exclusiveGoldenCorpusHealth(), {
      dapital: 60,
      cluely: 60,
      valid: true,
    });
    for (const companyId of ["dapital", "cluely"] as const) {
      const corpus = exclusiveGoldenCorpus(companyId);
      assert.equal(corpus.length, 60);
      assert.equal(new Set(corpus.map((row) => row.id)).size, 60);
      assert.ok(corpus.every((row) => row.script.startsWith("Stewie:")));
      assert.ok(corpus.every((row) => row.angle && row.feature && row.teachingPoint));
    }
  });

  it("derives a flexible pain-first production grammar instead of copying old claims", () => {
    for (const companyId of ["dapital", "cluely"] as const) {
      const prompt = exclusiveGoldenStructurePrompt(companyId);
      assert.match(prompt, /exactly 12 alternating dialogue turns/i);
      assert.match(prompt, /start with Stewie/i);
      assert.match(prompt, /reveal .+ only after the (?:pain|live pressure) is obvious/i);
      assert.match(prompt, /Turn 9: reveal/i);
      assert.doesNotMatch(prompt, /Turns 6-8: reveal/i);
      assert.doesNotMatch(prompt, /hidden mechanism/i);
      assert.match(prompt, /protect the conversation first/i);
      assert.match(prompt, /short natural reaction may simply answer the previous turn and continue its visual/i);
      assert.doesNotMatch(prompt, /every turn must give an editor/i);
    }
  });

  it("projects all golden rhythms without exposing legacy overlong line counts", () => {
    for (const companyId of ["dapital", "cluely"] as const) {
      for (const reference of exclusiveGoldenCorpus(companyId)) {
        const prompt = exclusiveGoldenReferencePrompt(reference);
        assert.match(prompt, /Production-safe turn rhythm:/i);
        assert.match(prompt, /Historical line lengths and beat count are not production authority/i);
        assert.match(prompt, /current exact 12-turn writer envelope/i);
        assert.doesNotMatch(prompt, /\b\d+w\b/i);
        assert.doesNotMatch(prompt, /\s->\s/i, "historical sequence length must not leak through a beat list");
        assert.doesNotMatch(prompt, /Proven turn-length rhythm/i);
      }
    }
    assert.match(exclusiveGoldenStructurePrompt("dapital"), /Target 165-190 spoken words/i);
    assert.match(exclusiveGoldenStructurePrompt("cluely"), /Target 165-200 spoken words/i);
    const g09 = exclusiveGoldenCorpus("dapital").find((reference) => reference.id === "G09");
    assert.ok(g09);
    assert.doesNotMatch(exclusiveGoldenReferencePrompt(g09), /\b35w\b/i);
  });

  it("keeps every rotating production brief inside the same source-free lexical policy as final dialogue", () => {
    // Nineteen production cycles exercise every dialogue-pressure variant in
    // addition to the independently rotating optional-setting pool.
    for (const companyId of ["dapital", "cluely"] as const) {
      for (let number = 1; number <= 1_140; number += 1) {
        const referenceId = `G${String(((number - 1) % 60) + 1).padStart(2, "0")}`;
        const brief = exclusiveGoldenProductionAngleBrief(companyId, referenceId, number);
        assert.ok(brief);
        assert.deepEqual(
          sourceFreeInventoryLexicalIssues(companyId, brief),
          [],
          `${companyId} #${number} ${referenceId}: ${brief}`,
        );
        assert.doesNotMatch(
          brief,
          /outside facts|hidden mechanism|visible object|opening object|object Stewie trusted|visible behavior|visible interpretations/i,
        );
      }
    }
  });

  it("blocks trading fills without rejecting ordinary uses of filled", () => {
    for (const text of [
      "Confidence filled in the sentence your translation left out.",
      "A crowded market post filled the screen.",
      "The dashboard glow filled the room.",
      "I filled the blank in my notes.",
      "I checked what got filled in the form.",
      "The app was closed when sunlight filled the room.",
      "Dapital stayed open while a crowded post filled the screen.",
    ]) {
      assert.deepEqual(sourceFreeInventoryLexicalIssues("dapital", text), [], text);
    }
    for (const text of [
      "Dapital shows what got filled.",
      "The order was filled.",
      "I compared the filled order.",
      "The platform tracks my trade fills.",
      "Dapital fills orders.",
      "The app filled my order.",
      "Dapital logs fills.",
    ]) {
      assert.ok(
        sourceFreeInventoryLexicalIssues("dapital", text)
          .some((issue) => /unsupported capability or performance claim/i.test(issue)),
        text,
      );
    }
  });

  it("keeps ordinary scene entries and move wording out of the product-claim gate", () => {
    for (const text of [
      "My journal has four entries and none of them explains my reasoning.",
      "He thought the move was over, while I read the same sentence differently.",
    ]) {
      assert.deepEqual(sourceFreeInventoryLexicalIssues("dapital", text), [], text);
    }
    assert.ok(
      sourceFreeInventoryLexicalIssues("dapital", "Dapital tracks my positions and journal entries.")
        .some((issue) => /unsupported capability or performance claim/i.test(issue)),
    );
    assert.ok(
      sourceFreeInventoryLexicalIssues("dapital", "It tracks my positions.")
        .some((issue) => /unsupported capability or performance claim/i.test(issue)),
    );
  });

  it("does not reintroduce the props and reactions that distorted the canary drafts", () => {
    const g10 = exclusiveGoldenProductionAngleBrief("dapital", "G10", 130);
    const g11 = exclusiveGoldenProductionAngleBrief("dapital", "G11", 131);
    assert.ok(g10);
    assert.ok(g11);
    assert.match(g10, /SCRIPT THESIS[\s\S]*EXPLANATORY ANGLE[\s\S]*PRODUCT ROLE IN THIS STORY/i);
    assert.match(g11, /SCRIPT THESIS[\s\S]*EXPLANATORY ANGLE[\s\S]*PRODUCT ROLE IN THIS STORY/i);
    assert.doesNotMatch(g10, /folded screenshot|muted headphones|spin(?:s|ning)? the chair|turns? it back/i);
    assert.doesNotMatch(g11, /translated post beside the original|eyes keep returning to the missing detail/i);
  });

  it("rotates the same golden reference into deterministic source-free production scenes", async () => {
    for (const companyId of ["dapital", "cluely"] as const) {
      const first = exclusiveGoldenProductionAngleBrief(companyId, "G01", 1);
      const nextCycle = exclusiveGoldenProductionAngleBrief(companyId, "G01", 61);
      assert.ok(first);
      assert.ok(nextCycle);
      assert.notEqual(first, nextCycle);
      assert.equal(nextCycle, exclusiveGoldenProductionAngleBrief(companyId, "G01", 61));
      assert.match(nextCycle, /SCRIPT THESIS/i);
      assert.match(nextCycle, /EXPLANATORY ANGLE:/i);
      assert.match(nextCycle, /PRODUCT ROLE IN THIS STORY:/i);
      assert.match(nextCycle, /optional setting inspiration:/i);
      assert.match(nextCycle, /natural dialogue priority:/i);
      assert.match(nextCycle, /setting is optional/i);
      assert.doesNotMatch(nextCycle, /visible object:|physical reaction and comic escalation:/i);
      const longRotation = Array.from({ length: 200 }, (_, cycle) =>
        exclusiveGoldenProductionAngleBrief(companyId, "G01", cycle * 60 + 1));
      assert.equal(new Set(longRotation).size, longRotation.length);

      const paletteQueries: string[] = [];
      const palette = await buildExclusiveVisualPalette({
        companyId,
        referenceId: "G01",
        angle: nextCycle,
        teachingPoint: "a fictional personal misunderstanding resolved inside the same scene",
        feature: "approved official product bridge",
        candidateLoader: async ({ slot, segment }) => {
          paletteQueries.push(segment.text);
          const candidateCount = slot === "concept_visual" ? 2 : 1;
          return Array.from({ length: candidateCount }, (_, index) => {
            const semanticVariant = slot === "concept_visual" ? index + 1 : 0;
            return candidate(slot, {
              clipId: `${companyId}-${slot}-${index + 1}`,
              summary: slot === "product_bridge" || slot === "cta_card"
                ? "approved official product bridge"
                : semanticVariant === 0
                  ? "person reads notes beside a phone screen"
                  : semanticVariant === 1
                    ? "analyst checks a chart on a desk monitor"
                    : "writer compares notes beside a laptop screen",
              semanticTags: semanticVariant === 0
                ? ["person", "reads", "notes", "phone", "screen"]
                : semanticVariant === 1
                  ? ["analyst", "checks", "chart", "desk", "monitor"]
                  : ["writer", "compares", "notes", "laptop", "screen"],
              assetIntents: slot === "product_bridge" || slot === "cta_card"
                ? ["official_product", "brand_asset"]
                : ["scene_visual"],
            });
          });
        },
      });
      assert.equal(palette.approved, true, palette.errors.join("; "));
      assert.equal(palette.referenceId, "G01");
      assert.equal("authoringAnchors" in palette, false);
      assert.equal(paletteQueries.length, 5);
      assert.ok(paletteQueries.every((query) => query.includes(nextCycle)));
    }
  });
});

describe("exclusive visual contract", () => {
  it("treats Dapital market gossip as semantic while cited research and performance remain literal proof", () => {
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "I stare at three open tabs on my laptop.",
    }), "semantic");
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "I repeated the wrong summary for two days.",
    }), "semantic");
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "My summary was not research.",
    }), "semantic");
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "Eleven tabs and zero original source, that's not research, that's a haunted house tour.",
    }), "semantic");
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "Research shows traders changed their behavior.",
    }), "literal_source");
    for (const claimBearingSource of [
      "Research clearly shows people changed their behavior.",
      "Research on saved posts found a pattern.",
      "Researchers found a pattern.",
      "Studies show people changed their behavior.",
      "Surveys show people changed their behavior.",
      "Articles say people changed their behavior.",
      "The data indicates a pattern.",
      "Reuters says the market changed.",
      "SEC says the policy changed.",
    ]) {
      assert.equal(classifyExclusiveVisualExpectation({
        companyId: "dapital",
        text: claimBearingSource,
      }), "literal_source", claimBearingSource);
    }
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "Every tab says the same thing, and everyone's screenshotting the exact same chart.",
    }), "semantic");
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "Three teams reported a measured 20 percent increase.",
    }), "literal_source");
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "Nobody checked the original source before repeating the claim.",
    }), "semantic");
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "No idea, nobody kept the original message, they kept their own version.",
    }), "semantic");
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "Everyone in the market repeated the same claim.",
    }), "semantic");
    for (const sweepingClaim of [
      "Nobody checks sources before trading.",
      "No one understands the market wording.",
      "Nobody copied a post before trading.",
      "Everyone saved the post before trading.",
      "Nobody worldwide kept the original post; they replaced it with their own summary.",
      "Nobody across the market kept the original post; they replaced it with their own summary.",
      "No one around the world saved the original post; they kept their own version.",
      "Nobody on the internet kept the original message; they kept their own version.",
      "No one in trading saved the original post; they kept their own summary.",
    ]) {
      assert.equal(classifyExclusiveVisualExpectation({
        companyId: "dapital",
        text: sweepingClaim,
      }), "semantic", sweepingClaim);
    }
    for (const marketGossip of [
      "BTC pumped 20 percent yesterday and every account lost its mind.",
      "Stewie's unverified hot take says Tesla is about to rally.",
      "The Fed rumor made the timeline act like a casino.",
    ]) {
      assert.equal(classifyExclusiveVisualExpectation({
        companyId: "dapital",
        text: marketGossip,
      }), "semantic", marketGossip);
    }
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: "My trading returns increased 20 percent.",
    }), "literal_source");
    // Cluely's evidence policy is unchanged.
    assert.equal(classifyExclusiveVisualExpectation({
      companyId: "cluely",
      text: "Every account says the result improved 20 percent.",
    }), "literal_source");
  });

  it("approves a script only when semantic, official-product, and CTA visuals are feasible", async () => {
    const script = [
      "Stewie: I stare at three open tabs on my laptop and lose the original link.",
      "Peter: My notebook sits beside the phone while I point at the missing page.",
      "Stewie: I reopen the original post beside my notes on the laptop screen.",
      "Peter: I compare the post timeline with the notes beside my keyboard.",
      "Stewie: Dapital keeps market conversations together while I compare their context.",
      "Peter: Comment ALPHA and I'll send you my checklist for checking original posts.",
    ].join("\n");
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "G01",
      script,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: fullyApprovedLoader,
    });

    assert.equal(contract.approved, true, contract.errors.join("; "));
    assert.deepEqual(contract.lines.map((line) => line.expectation), [
      "semantic",
      "semantic",
      "semantic",
      "semantic",
      "official_product",
      "cta",
    ]);
    assert.ok(
      contract.lines.filter((line) => line.expectation === "semantic")
        .every((line) => line.assetIds.length > 0 || line.continuePreviousVisual),
      "strong semantic gallery matches should be used without forcing an AI quota",
    );
    assert.equal(contract.lines.filter((line) =>
      line.allowAiConcept && line.assetIds.length === 0 && !line.continuePreviousVisual).length, 0);
    assert.ok(contract.lines.some((line) => line.slot === "hook_graphic" && line.assetIds.length > 0));
    assert.ok(contract.lines.filter((line) => line.expectation === "official_product" || line.expectation === "cta")
      .every((line) => line.assetIds.length > 0));
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", script), []);
    const duplicated = structuredClone(contract);
    const assignedLines = duplicated.lines.filter((line) => line.assetIds.length > 0);
    assignedLines[1].assetIds = [assignedLines[0].assetIds[0]];
    assert.deepEqual(
      validateExclusiveVisualContractBinding(duplicated, "dapital", script),
      [],
      "cross-line asset reuse is a best-effort variety concern, not a contract failure",
    );
    assert.match(
      validateExclusiveVisualContractBinding(contract, "dapital", `${script}\nPeter: Changed.`).join(" "),
      /does not match the script text/i,
    );
  });

  it("rotates only quality-equivalent retention hooks across distinct scripts", async () => {
    const selected = new Set<string>();
    const orderedSelections: string[] = [];
    const labels = ["amber", "blue", "coral", "denim", "ember", "frost", "green", "hazel"];
    for (const [offset, label] of labels.entries()) {
      const script = [
        `Stewie: My ${label} market tab yelled first and I treated the loudest post like gospel.`,
        "Peter: You trusted a loud post before reading the quieter replies beside it.",
        "Stewie: I reopened the original post beside my notes on the laptop screen.",
        "Peter: I compared the post timeline with the notes beside my keyboard.",
        "Stewie: Dapital keeps market posts together while I compare their context.",
        "Peter: Comment ALPHA and I'll send you my checklist for checking original posts.",
      ].join("\n");
      const contract = await buildExclusiveVisualContract({
        companyId: "dapital",
        referenceId: `G${58 + offset}`,
        script,
        approvedCtaTokens: ["ALPHA"],
        candidateLoader: async ({ slot, segment }) => {
          if (slot !== "hook_graphic") return fullyApprovedLoader({ slot, segment });
          return [
            candidate(slot, { clipId: "hook-a", score: 94, sourceManifest: "meme-hook-a.yaml" }),
            candidate(slot, { clipId: "hook-b", score: 92, sourceManifest: "meme-hook-b.yaml" }),
            candidate(slot, { clipId: "hook-c", score: 90, sourceManifest: "meme-hook-c.yaml" }),
            candidate(slot, { clipId: "hook-weak", score: 70, sourceManifest: "meme-hook-weak.yaml" }),
          ];
        },
      });
      assert.equal(contract.approved, true, contract.errors.join("; "));
      selected.add(contract.lines[0].assetIds[0]);
      orderedSelections.push(contract.lines[0].assetIds[0]);
      assert.notEqual(contract.lines[0].assetIds[0], "hook-weak");
    }
    assert.ok(selected.size >= 2, `expected hook diversity, got ${[...selected].join(", ")}`);
    for (let index = 1; index < orderedSelections.length; index += 1) {
      assert.notEqual(
        orderedSelections[index],
        orderedSelections[index - 1],
        `adjacent golden references reused ${orderedSelections[index]}`,
      );
    }
  });

  it("binds every contract row to the real script expectation and slot before AI is allowed", async () => {
    const script = [
      "Stewie: My laptop froze while a crowded market post filled the screen.",
      "Peter: A glass maze trapped a blinking key behind a floating door.",
      "Stewie: I opened the original post beside my notes on the laptop screen.",
      "Peter: Three teams reported a measured 20 percent increase on the laptop screen.",
      "Stewie: I pointed at the timeline while my notebook stayed open on the desk.",
      "Peter: I compared the post with my notes beside the keyboard.",
      "Stewie: Dapital shows market posts together on my laptop screen.",
      "Peter: Comment ALPHA while the checklist sits on my laptop screen.",
    ].join("\n");
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "binding-tamper",
      script,
      approvedCtaTokens: ["ALPHA"],
      sourceReceiptIds: ["trusted-receipt"],
      candidateLoader: async ({ slot, segment }) => [candidate(slot, {
        clipId: `${slot}-${segment.lineNumber}-binding`,
        summary: segment.text,
        ...(slot === "proof_source" ? { assetIntents: ["source_screenshot"] } : {}),
      })],
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.deepEqual(validateExclusiveVisualContractBinding(contract, "dapital", script), []);

    const changedText = structuredClone(contract);
    changedText.lines[0].spokenText = "A different sentence on the same laptop screen.";
    assert.match(
      validateExclusiveVisualContractBinding(changedText, "dapital", script).join(" "),
      /spoken text does not match the script line/i,
    );

    for (const protectedExpectation of ["literal_source", "official_product", "cta"] as const) {
      const downgraded = structuredClone(contract);
      const protectedLine = downgraded.lines.find((line) =>
        line.expectation === protectedExpectation,
      );
      assert.ok(protectedLine);
      protectedLine.expectation = "semantic";
      protectedLine.slot = "concept_visual";
      protectedLine.assetIds = [];
      protectedLine.allowAiConcept = true;

      const issues = validateExclusiveVisualContractBinding(downgraded, "dapital", script).join(" ");
      assert.match(issues, new RegExp(`expectation semantic does not match script expectation ${protectedExpectation}`));
      assert.match(issues, /slot concept_visual does not match script slot/i);
    }

    const wrongSlot = structuredClone(contract);
    const productLine = wrongSlot.lines.find((line) => line.expectation === "official_product");
    assert.ok(productLine);
    productLine.slot = "concept_visual";
    assert.match(
      validateExclusiveVisualContractBinding(wrongSlot, "dapital", script).join(" "),
      /slot concept_visual does not match script slot product_bridge/i,
    );
  });

  it("rejects product claims without official assets and literal claims without a trusted receipt", async () => {
    const script = [
      "Stewie: I stare at my laptop while the meeting room goes quiet.",
      "Peter: Cluely keeps relevant live context organized while I answer.",
      "Stewie: Three teams reported a measured 20 percent increase.",
      "Peter: Comment CALL and I'll send you the difficult-call checklist.",
    ].join("\n");
    const contract = await buildExclusiveVisualContract({
      companyId: "cluely",
      referenceId: "G01",
      script,
      approvedCtaTokens: ["CALL"],
      candidateLoader: async ({ slot }: { slot: DapitalLibrarySlot }) =>
        slot === "product_bridge" ? [] : [candidate(slot)],
    });

    assert.equal(contract.approved, false);
    assert.ok(contract.errors.some((error) => /no approved official product_bridge asset/i.test(error)));
    assert.ok(contract.errors.some((error) => /without a trusted source receipt/i.test(error)));
  });

  it("does not route a declarative clause to reaction_meme merely because it contains what", async () => {
    const script = [
      "Stewie: My laptop froze while a crowded post filled the screen.",
      "Peter: I opened my notes beside the laptop and pointed at the page.",
      "Stewie: I write down what belongs on the laptop screen beside my notes.",
      "Peter: I compare the original post with the timeline on screen.",
      "Stewie: What happens to the laptop screen when the post disappears?",
      "Peter: What do I do with that?",
      "Stewie: Dapital keeps market conversations together while I compare their context.",
      "Peter: Comment ALPHA and I'll send you my checklist for checking original posts.",
    ].join("\n");
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "reaction-routing",
      script,
      approvedCtaTokens: ["ALPHA"],
      candidateLoader: fullyApprovedLoader,
    });

    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.equal(contract.lines[2].slot, "concept_visual");
    assert.equal(contract.lines[4].slot, "concept_visual");
    assert.equal(contract.lines[5].slot, "reaction_meme");
    assert.equal(contract.lines[5].continuePreviousVisual, true);
  });

  it("rejects malformed contract rows before binding can dereference them", () => {
    const shell = {
      version: "golden-v1",
      companyId: "dapital",
      referenceId: "malformed",
      scriptSha256: "hash",
      approved: true,
      errors: [],
    };
    assert.equal(isExclusiveVisualContract({ ...shell, lines: [null] }), false);
    assert.equal(isExclusiveVisualContract({
      ...shell,
      lines: [{
        lineNumber: 1,
        spokenText: "Exactly.",
        expectation: "semantic",
        slot: "reaction_meme",
        visualIntent: "reaction",
        assetIds: [42],
        allowAiConcept: false,
        continuePreviousVisual: true,
      }],
    }), false);
  });
});

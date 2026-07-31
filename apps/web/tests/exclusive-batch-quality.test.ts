import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  validateExclusiveBatchScript,
  validateExclusiveBrollMix,
} from "../lib/exclusiveBatchQuality";
import type { FrameBroll, MainCompositionInputProps } from "../lib/types";

const VALID_DAPITAL_SCRIPT = `Peter: Why does every trader discover the biggest market story after the move is already crowded?
Stewie: Because the loudest timeline usually repeats a signal after everyone has already seen it.
Peter: So the real trap is arriving late, chasing noise, and mistaking popularity for useful context.
Stewie: Exactly, a better workflow starts by comparing regional discussion, source pages, and the market reaction.
Peter: That sounds less exciting than copying a screenshot from a creator who deletes every losing post.
Stewie: Dapital organizes a global trading feed so you can inspect ideas and context in one place.
Peter: So I still verify the source and decide for myself instead of treating the feed as advice.
Stewie: Correct, the useful part is seeing the conversation earlier while keeping the evidence attached.
Peter: That gives me a research workflow, not a magic promise that every idea will work.
Stewie: Comment ALPHA and I will send the global market research watchlist.`;

const NATURAL_TENSION_DAPITAL_SCRIPT = `Peter: A cropped caption made my notes sound more certain than they were.
Stewie: I saved the image because the bold type looked official.
Peter: The missing sentence changed what that caption meant.
Stewie: I skipped the link and trusted my rushed summary.
Peter: That is your problem because the shortcut changes your understanding.
Stewie: Fair, I treated a screenshot like the entire conversation.
Peter: That is why I use Dapital to keep market posts together while comparing them.
Stewie: Right, I found the sentence my screenshot had cut off.
Peter: Your notes were arguing with a caption, not the original post.
Stewie: Now I understand why my summary sounded too certain.
Peter: Your summary makes sense now that the missing sentence is back.
Stewie: Comment ALPHA and I'll send you a checklist for reviewing market claims.`;

function frameBroll(overrides: Partial<FrameBroll>): FrameBroll {
  return {
    url: "/generated/broll/default.mp4",
    startFrame: 0,
    endFrame: 60,
    source: "manual",
    mediaType: "video",
    libraryClipId: "approved-gallery-fixture",
    sourceManifest: "manifests/approved-fixture.yaml",
    rightsStatus: "stock_free_license",
    allowedUse: "production",
    qaStatus: "pass",
    approvalBasis: "clip_qa",
    librarySlotTypes: ["concept_visual"],
    ...overrides,
  };
}

function mixProps(assets: FrameBroll[]): MainCompositionInputProps {
  return {
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "dapital",
    background: null,
    segments: assets.map((asset, index) => ({
      id: `segment-${index + 1}`,
      lineNumber: index + 1,
      text: `Line ${index + 1}`,
      speaker: index % 2 === 0 ? "peter" : "stewie",
      audioUrl: "/generated/audio/test.mp3",
      durationInFrames: 90,
      broll: asset,
      brolls: [asset],
      words: [],
      captionGroups: [],
    })),
  };
}

describe("exclusive script quality gate", () => {
  it("accepts a complete late-product Dapital script with an allowed CTA", () => {
    const report = validateExclusiveBatchScript("dapital", VALID_DAPITAL_SCRIPT);

    assert.equal(report.ok, true, report.errors.join("\n"));
    assert.equal(report.productPlacementPct, 50);
    assert.equal(report.lineCount, 10);
  });

  it("accepts a nutritious content-only script without silently demanding an ad", () => {
    const contentOnly = VALID_DAPITAL_SCRIPT
      .replace(
        "Stewie: Dapital organizes a global trading feed so you can inspect ideas and context in one place.",
        "Stewie: Slowing down exposes which claim came first and which account merely copied the noise.",
      )
      .replace(
        "Stewie: Comment ALPHA and I will send the global market research watchlist.",
        "Stewie: Which side would you trust, the loud crowd or the original source?",
      );
    const normal = validateExclusiveBatchScript("dapital", contentOnly);
    assert.ok(normal.errors.some((error) => /never mentions Dapital|CTA|Product/i.test(error)));
    const editorial = validateExclusiveBatchScript("dapital", contentOnly, { contentOnly: true });
    assert.equal(editorial.ok, true, editorial.errors.join("\n"));
  });

  it("recognizes a natural human downside before the fixed line-seven Dapital bridge", () => {
    const report = validateExclusiveBatchScript("dapital", NATURAL_TENSION_DAPITAL_SCRIPT);

    assert.equal(report.ok, true, report.errors.join("\n"));
    assert.equal(report.productPlacementPct, 50);
    assert.equal(report.lineCount, 12);
  });

  it("checks the closing CTA even when an earlier line contains download-like wording", () => {
    const invalid = VALID_DAPITAL_SCRIPT
      .replace(
        "Correct, the useful part is seeing the conversation earlier while keeping the evidence attached.",
        "Correct, download the source notes first, then compare the conversation while keeping the evidence attached.",
      )
      .replace("Comment ALPHA", "Comment CHEAT");
    const report = validateExclusiveBatchScript("dapital", invalid);

    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => /CTA keyword CHEAT is not in the brand playbook/i.test(error)));
  });

  it("blocks a product mention before the market tension", () => {
    const invalid = VALID_DAPITAL_SCRIPT.replace(
      "Because the loudest timeline usually repeats a signal after everyone has already seen it.",
      "Dapital puts the global feed in one place before we have explained why late signals are dangerous.",
    );
    const report = validateExclusiveBatchScript("dapital", invalid);

    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => /Product appears before an inferred tension line/i.test(error)));
  });

  it("blocks a product bridge outside the playbook window even when SOP labels it reviewable", () => {
    const invalid = VALID_DAPITAL_SCRIPT
      .replace(
        "That sounds less exciting than copying a screenshot from a creator who deletes every losing post.",
        "Dapital sounds less chaotic than copying a screenshot from a creator who deletes every losing post.",
      )
      .replace(
        "Dapital organizes a global trading feed so you can inspect ideas and context in one place.",
        "It organizes a global trading feed so you can inspect ideas and context in one place.",
      );
    const report = validateExclusiveBatchScript("dapital", invalid);

    assert.equal(report.productPlacementPct, 40);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => /Product placement is 40%, outside 45-80%/i.test(error)));
    assert.deepEqual(report.warnings, []);
  });

  it("blocks unsourced exact claims and broken speaker alternation", () => {
    const invalid = VALID_DAPITAL_SCRIPT
      .replace(
        "Dapital organizes a global trading feed so you can inspect ideas and context in one place.",
        "Dapital pays creators exactly $467.69 while organizing a global trading feed in one place.",
      )
      .replace(
        "Peter: So I still verify the source",
        "Stewie: So I still verify the source",
      );
    const report = validateExclusiveBatchScript("dapital", invalid);

    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => /exact metric.*without a per-script source receipt/i.test(error)));
    assert.ok(report.errors.some((error) => /must alternate/i.test(error)));
  });
});

describe("exclusive B-roll mix gate", () => {
  it("accepts AI concept B-roll mixed with a non-CTA approved gallery asset", () => {
    const report = validateExclusiveBrollMix(mixProps([
      frameBroll({
        source: "generated",
        url: "/generated/broll/ai-concept.jpg",
        mediaType: "image",
        query: "concept_visual regional market conversations without text",
        sopSlotType: "concept_visual",
      }),
      frameBroll({
        source: "manual",
        url: "/generated/broll/gallery/market-reaction.mp4",
        query: "dapital approved library gallery reaction clip",
      }),
    ]));

    assert.deepEqual(report, {
      ok: true,
      generatedCount: 1,
      generatedConceptCount: 1,
      galleryCount: 1,
      errors: [],
    });
  });

  it("allows zero content-gallery assets when the contract chose AI", () => {
    const report = validateExclusiveBrollMix(mixProps([
      frameBroll({
        source: "generated",
        mediaType: "image",
        query: "concept_visual signal map",
        sopSlotType: "concept_visual",
      }),
      frameBroll({
        source: "manual",
        url: "/generated/broll/gallery/cta-card.mp4",
        query: "approved library gallery cta_card brand close",
        librarySlotTypes: ["cta_card"],
      }),
    ]));

    assert.equal(report.ok, true, report.errors.join("\n"));
    assert.equal(report.galleryCount, 0);
    assert.deepEqual(report.errors, []);
  });

  it("does not miscount a final product or CTA asset as content gallery", () => {
    for (const sopSlotType of ["product_bridge", "cta_card"] as const) {
      const report = validateExclusiveBrollMix(mixProps([
        frameBroll({
          source: "generated",
          mediaType: "image",
          query: "concept_visual comparison workflow",
          sopSlotType: "concept_visual",
        }),
        frameBroll({
          source: "manual",
          url: `/generated/broll/gallery/final-${sopSlotType}.mp4`,
          query: "approved library gallery context clip",
          librarySlotTypes: ["concept_visual"],
          sopSlotType,
        }),
      ]));

      assert.equal(report.ok, true, `${sopSlotType}: ${report.errors.join("\n")}`);
      assert.equal(report.galleryCount, 0, sopSlotType);
      assert.deepEqual(report.errors, [], sopSlotType);
    }
  });

  it("blocks generated B-roll assigned to a proof slot", () => {
    const report = validateExclusiveBrollMix(mixProps([
      frameBroll({
        source: "generated",
        mediaType: "image",
        query: "proof_source dashboard with fake numbers",
        sopSlotType: "proof_source",
      }),
      frameBroll({
        source: "manual",
        url: "/generated/broll/gallery/market-source.mp4",
        query: "approved library gallery market source clip",
      }),
    ]));

    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => /Generated B-roll is assigned to a proof/i.test(error)));
  });

  it("blocks generated assets in proof, product, or CTA slots even when their text looks harmless", () => {
    for (const sopSlotType of ["proof_source", "product_bridge", "cta_card"] as const) {
      const report = validateExclusiveBrollMix(mixProps([
        frameBroll({
          source: "generated",
          mediaType: "image",
          query: "safe abstract comparison concept",
          sopSlotType: "concept_visual",
        }),
        frameBroll({
          source: "generated",
          mediaType: "image",
          query: "abstract clean scene",
          title: "neutral visual",
          sopSlotType,
        }),
        frameBroll({
          source: "manual",
          query: "approved library gallery context clip",
          sopSlotType: "concept_visual",
        }),
      ]));

      assert.equal(report.ok, false, sopSlotType);
      assert.ok(
        report.errors.some((error) => /Generated B-roll is assigned to a proof, product, or CTA slot/i.test(error)),
        sopSlotType,
      );
    }
  });

  it("does not accept an untyped generated asset as the required AI concept", () => {
    const report = validateExclusiveBrollMix(mixProps([
      frameBroll({ source: "generated", mediaType: "image", query: "generic generated cutaway" }),
      frameBroll({ source: "manual", query: "approved library gallery meeting clip" }),
    ]));

    assert.equal(report.ok, false);
    assert.equal(report.generatedCount, 1);
    assert.equal(report.generatedConceptCount, 0);
    assert.ok(report.errors.some((error) => /semantic hook, concept, or reaction slot/i.test(error)));
  });

  it("does not reject a semantic AI scene merely because its natural text mentions app-like objects", () => {
    for (const query of [
      "I closed the login tab and took a breath.",
      "The dashboard glow filled the room.",
      "Pricing was still open on my laptop.",
      "I pictured a checkout line winding around the desk.",
    ]) {
      const report = validateExclusiveBrollMix(mixProps([
        frameBroll({
          source: "generated",
          mediaType: "image",
          query,
          sopSlotType: "concept_visual",
        }),
      ]));
      assert.equal(report.ok, true, `${query}: ${report.errors.join("\n")}`);
    }
  });

  it("allows a real multi-role proof and CTA clip without counting it as content gallery", () => {
    const report = validateExclusiveBrollMix(mixProps([
      frameBroll({
        source: "generated",
        mediaType: "image",
        sopSlotType: "concept_visual",
        query: "safe generated concept",
      }),
      frameBroll({
        source: "manual",
        libraryClipId: "cluely_official_2m_hiring__ground_zero_logo_card",
        query: "official logo proof card",
        librarySlotTypes: ["proof_source", "cta_card"],
      }),
    ]));

    assert.equal(report.ok, true, report.errors.join("\n"));
    assert.equal(report.galleryCount, 0);
    assert.deepEqual(report.errors, []);
  });
});

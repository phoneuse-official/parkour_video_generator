import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { narrationGainForText, textLooksLikeCallToAction } from "../lib/ctaAudio";
import { isCallToActionText } from "../lib/ctaText";

describe("shared CTA text classifier", () => {
  it("recognizes explicit audience actions across QA, B-roll and audio consumers", () => {
    for (const text of [
      "Comment ALPHA and I will send the checklist.",
      "Save this checklist before your next research session.",
      "Tap the link in my bio for the full research checklist.",
      "Check the link in my bio before reviewing the original post.",
      "Search Dapital to organize global market conversations before comparing context.",
      "Use ALPHA to get the market-claims checklist.",
    ]) {
      assert.equal(isCallToActionText(text, ["ALPHA"]), true, text);
      assert.equal(textLooksLikeCallToAction(text), true, text);
      assert.equal(narrationGainForText(text), 1.28, text);
    }
  });

  it("treats drop as a CTA only with an audience object", () => {
    for (const text of [
      "Drop a comment below and I will send it.",
      "Drop your emoji below for the checklist.",
      "Drop CALL and I'll send you the workflow.",
    ]) {
      assert.equal(isCallToActionText(text, ["CALL"]), true, text);
    }
    for (const text of [
      "Drop the budget numbers. That project never had a budget slide.",
      "Drop that habit before your next interview.",
      "Drop the vendor issue too. He asked about the project.",
    ]) {
      assert.equal(isCallToActionText(text, ["CALL"]), false, text);
    }
  });

  it("leaves ordinary first-person link and checklist narration untouched", () => {
    for (const text of [
      "I send the link to my notes before comparing the original wording.",
      "I get the link from my notes before checking the saved claim.",
      "I compare the link below the headline with my saved notes.",
      "I check the original link before comparing the saved post.",
      "The download failed before I could review the original source.",
      "That checklist keeps my research notes organized beside the source.",
    ]) {
      assert.equal(isCallToActionText(text, ["ALPHA"]), false, text);
      assert.equal(textLooksLikeCallToAction(text), false, text);
      assert.equal(narrationGainForText(text), 1, text);
    }
  });
});

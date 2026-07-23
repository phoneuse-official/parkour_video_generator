import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { prepareTtsText } from "../lib/ttsText";

describe("TTS slang expansion", () => {
  it("speaks lowercase slang instead of spelling it letter-by-letter", () => {
    assert.match(prepareTtsText("This roast is savage af.").spokenText, /savage as hell/i);
    assert.match(prepareTtsText("ngl that was rough").spokenText, /not gonna lie/i);
    assert.match(prepareTtsText("istg you choked").spokenText, /I swear to god/i);
    assert.match(prepareTtsText("tbh you got cooked").spokenText, /to be honest/i);
  });

  it("leaves the caption token untouched while only the spoken form expands", () => {
    const prepared = prepareTtsText("savage af");
    assert.match(prepared.captionText, /\baf\b/i);
    assert.match(prepared.spokenText, /as hell/i);
  });

  it("does not expand uppercase AF, which is an acronym, not slang", () => {
    // atrial fibrillation, camera autofocus — must stay "AF", never "as hell"
    // (Codex review of 6e18e51).
    assert.doesNotMatch(prepareTtsText("The patient has AF.").spokenText, /as hell/i);
    assert.doesNotMatch(prepareTtsText("Use AF mode for the camera.").spokenText, /as hell/i);
  });
});

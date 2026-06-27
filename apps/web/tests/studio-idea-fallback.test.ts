import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  extractStudioDialogueLines,
  expandCreateIdeaToStudioScript,
  hasUsableStudioDialogueScript,
  normalizeStudioDialogueScript,
} from "../lib/studioIdeaFallback";

describe("Create idea Studio fallback", () => {
  it("expands a one-line idea into a full Peter and Stewie script", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "AI interview panic",
      companyName: "InterviewCoder",
      ctaText: "Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
    });

    const lines = script.split("\n");
    assert.equal(lines.length, 9);
    assert.equal(hasUsableStudioDialogueScript(script), true);
    assert.match(script, /brutal part of coding interviews/i);
    assert.match(script, /Peter: And InterviewCoder is the backup brain for that part\?/);
    assert.doesNotMatch(script, /interviewpeter20/i);
    assert.match(script, /Comment FREEZE below/);
  });

  it("turns long InterviewCoder ideas into natural dialogue instead of pasting the whole idea", () => {
    const idea =
      "Free coding resources get you interviews, but candidates still freeze in the live coding round because they cannot explain approach, edge cases, complexity, and tradeoffs under pressure.";
    const script = expandCreateIdeaToStudioScript({
      idea,
      companyName: "InterviewCoder",
      ctaText: "Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
    });

    const lines = script.split("\n");
    assert.equal(lines.length, 9);
    assert.equal(hasUsableStudioDialogueScript(script), true);
    assert.equal(lines[0], "Stewie: Free coding resources can get you interviews. They do not save you when the live round starts.");
    assert.equal(lines[1], "Peter: Wait, so the GitHub repo gets me the call, but the interviewer still cooks me?");
    assert.doesNotMatch(lines[0], /because they cannot explain/i);
    assert.doesNotMatch(lines[1], /because they cannot explain/i);
    assert.match(script, /approach, edge cases, complexity, and tradeoffs/);
    assert.match(script, /InterviewCoder is supposed to keep me from going silent/);
    assert.doesNotMatch(script, /interviewpeter20/i);
  });

  it("uses a soft CTA when the Create idea asks for a soft ad", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "InterviewCoder soft ad: candidates freeze when the interviewer watches their live coding screen.",
      companyName: "InterviewCoder",
      ctaText: "Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
    });

    assert.match(script, /Try InterviewCoder before your next live coding round/i);
    assert.doesNotMatch(script, /Comment FREEZE|interviewpeter20/i);
  });

  it("rejects a single idea line as an unusable Studio dialogue script", () => {
    assert.equal(hasUsableStudioDialogueScript("AI interview panic"), false);
  });

  it("normalizes pasted inline dialogue instead of embedding speaker labels in the fallback topic", () => {
    const pasted = [
      "Stewie: Free coding resources are useless if you freeze on the live screen.",
      "Peter: Wait, so the website gets me ready, but the interviewer still cooks me?",
      "Stewie: Exactly. Practice feels calm because nobody is watching your cursor.",
      "Peter: Bro, the second they watch me type, my brain starts buffering.",
      "Stewie: You need a pattern plan before the call.",
      "Peter: So it is not just solving the problem?",
      "Stewie: No. It is explaining the path while the clock is eating you alive.",
    ].join(" ");

    const normalized = normalizeStudioDialogueScript(pasted);
    assert.ok(normalized);
    assert.equal(normalized.split("\n").length, 7);
    assert.equal(hasUsableStudioDialogueScript(pasted), true);

    const fallback = expandCreateIdeaToStudioScript({
      idea: pasted,
      companyName: "InterviewCoder",
      ctaText: "Comment FREEZE below.",
    });
    assert.equal(fallback, normalized);
    assert.doesNotMatch(fallback, /truth about Stewie:/i);
  });

  it("extracts speaker turns from one long pasted line", () => {
    const lines = extractStudioDialogueLines(
      "Peter: Wait, what is happening? Stewie: The call pressure changes everything. Peter: Bro, that is evil.",
    );

    assert.deepEqual(lines, [
      "Peter: Wait, what is happening?",
      "Stewie: The call pressure changes everything.",
      "Peter: Bro, that is evil.",
    ]);
  });

  it("keeps non-interview ideas topical across the fallback script", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "高效习惯",
      companyName: "InterviewCoder",
      ctaText: "Comment HABIT below for the simple checklist.",
    });

    assert.equal(script.split("\n").length, 9);
    assert.equal(hasUsableStudioDialogueScript(script), true);
    assert.equal((script.match(/高效习惯/g) ?? []).length >= 4, true);
    assert.doesNotMatch(script, /coding interviews|watching your cursor|live round/i);
    assert.doesNotMatch(script, /InterviewCoder/);
    assert.match(script, /trigger obvious, the first step tiny, and the reward immediate/);
    assert.match(script, /Comment HABIT below/);
    assert.doesNotMatch(script, /FREEZE|interviewpeter20/i);
  });

  it("uses sleep-specific CTA language for sleep and wake-up ideas", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "睡眠和起床",
      companyName: "InterviewCoder",
      ctaText: "Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
    });

    assert.match(script, /Comment SLEEP below/);
    assert.doesNotMatch(script, /FREEZE|interviewpeter20/i);
  });
});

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

  it("never adds a product or CTA when the idea explicitly requests no advertising", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "Explain binary search clearly. No advertisement or product promotion.",
      companyName: "InterviewCoder",
      ctaText: "Comment SEARCH below. Try InterviewCoder.",
      scriptMode: "technical_explainer",
    });

    assert.equal(script.split("\n").length, 9);
    assert.doesNotMatch(script, /InterviewCoder|comment|dm|discount|link|promotion|advertis/i);
    assert.doesNotMatch(script, /or product promotion/i);
    assert.match(script, /mechanism|predict|explain/i);
  });

  it("expands InterviewCoder tool/resource mode into a resource-first structure", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "free GitHub repo for coding interview patterns",
      companyName: "InterviewCoder",
      ctaText: "Comment DSA below. He'll DM you the DSA checklist.",
      scriptMode: "tool_or_resource",
    });

    const lines = script.split("\n");
    assert.equal(lines.length, 9);
    assert.match(lines[0] ?? "", /GitHub repo/i);
    assert.match(script, /resource gives information/i);
    assert.match(lines[7] ?? "", /InterviewCoder/);
    assert.match(lines[8] ?? "", /Comment DSA/);
  });

  it("expands InterviewCoder technical explainer mode into mechanism-first dialogue", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "why candidates freeze explaining dynamic programming in a coding interview",
      companyName: "InterviewCoder",
      ctaText: "Comment DP below. He'll DM you the DP checklist.",
      scriptMode: "technical_explainer",
    });

    assert.equal(script.split("\n").length, 9);
    assert.match(script, /mechanism/i);
    assert.match(script, /invariant|edge case|complexity|tradeoff/i);
    assert.match(script, /cannot explain why the move works/i);
  });

  it("expands InterviewCoder fix tutorial mode into ordered action steps", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "coding interview freeze when interviewer watches screen",
      companyName: "InterviewCoder",
      ctaText: "Comment FIX below. He'll DM you the live routine.",
      scriptMode: "fix_tutorial",
    });

    assert.equal(script.split("\n").length, 9);
    assert.match(script, /First,/);
    assert.match(script, /Then/);
    assert.match(script, /next small step/i);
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

  it("expands Dapital ideas into a trading-native fallback script", () => {
    const script = expandCreateIdeaToStudioScript({
      idea: "English Twitter is late to global alpha and trading creators post ideas for free",
      companyId: "dapital",
      companyName: "Dapital",
      ctaText: "Comment ALPHA below.",
    });

    assert.equal(script.split("\n").length, 7);
    assert.match(script, /English Twitter|Trading creators/i);
    assert.match(script, /Dapital/i);
    assert.match(script, /Comment (ALPHA|CREATOR)/i);
    assert.doesNotMatch(script, /InterviewCoder|coding interviews|Cluely|levels\.fyi/i);
  });
});

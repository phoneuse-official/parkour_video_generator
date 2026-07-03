import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { scriptSimilarity, validateGeneratedScript } from "../lib/scriptGeneration";
import { readJsonScripts } from "../scripts/cli-render-batch";

function shingles(text: string): string[] {
  const words = text.toLowerCase().split(/[^a-z0-9']+/).filter((w) => w.length > 1);
  const out: string[] = [];
  for (let i = 0; i + 4 <= words.length; i += 1) out.push(words.slice(i, i + 4).join(" "));
  return out;
}

const GOOD_SCRIPT = [
  "Peter: Most sales reps lose the deal in the first ten seconds of silence.",
  "Stewie: Bro I just freeze. Total blue-screen.",
  "Peter: Because you treat the pause like a threat instead of a setup.",
  "Stewie: So what am I supposed to do, monologue at them?",
  "Peter: You anchor the number, then you shut up and let it land.",
  "Stewie: I physically cannot shut up. It's a medical condition.",
  "Peter: That's why closers run Cluely on the call.",
  "Stewie: Wait, it feeds you the next line live?",
  "Peter: It reads the moment and hands you the anchor before you ramble.",
  "Stewie: So the silence becomes a weapon.",
  "Peter: Exactly. The prospect fills it, you close it.",
  "Stewie: Okay drop the checklist, I need this before Monday's call.",
  "Peter: Comment CLOSER and I'll send the silence playbook.",
].join("\n");

describe("script generation screening", () => {
  it("accepts a well-formed brand-safe script", () => {
    const issues = validateGeneratedScript(GOOD_SCRIPT, {
      brandPattern: /\bcluely\b/i,
      forbiddenPatterns: [/guaranteed profit/i],
    });
    assert.deepEqual(issues, []);
  });

  it("flags hook-line brand mentions, missing CTA, and guardrail hits", () => {
    const bad = [
      "Peter: Cluely is the best tool ever made.",
      "Stewie: Guaranteed profit, right?",
      "Peter: Yes, guaranteed profit for everyone.",
      "Stewie: Cool.",
      "Peter: The end.",
      "Stewie: Bye.",
      "Peter: Line seven.",
      "Stewie: Line eight.",
      "Peter: Line nine.",
      "Stewie: Line ten filler.",
    ].join("\n");
    const issues = validateGeneratedScript(bad, {
      brandPattern: /\bcluely\b/i,
      forbiddenPatterns: [/guaranteed profit/i],
    });
    assert.ok(issues.some((i) => /hook line/.test(i)), issues.join("; "));
    assert.ok(issues.some((i) => /CTA/.test(i)), issues.join("; "));
    assert.ok(issues.some((i) => /guardrail/.test(i)), issues.join("; "));
  });

  it("rejects scripts that exceed a claim-density cap", () => {
    const cap = {
      pattern: /\b(overlays?|feeds? (you|me)|prompts?|real[- ]?time)\b/i,
      max: 2,
      label: "UI-behavior claims",
    };
    // GOOD_SCRIPT has exactly two matching lines ("feeds you the next line
    // live" does not match; "hands you the anchor" does not match) — build a
    // variant with three explicit UI lines to trip the cap.
    const dense = GOOD_SCRIPT.replace(
      "Peter: That's why closers run Cluely on the call.",
      "Peter: Cluely overlays prompts on your screen and feeds you real-time cues.",
    ).replace(
      "Peter: It reads the moment and hands you the anchor before you ramble.",
      "Peter: It watches the call and feeds you prompts in real time.",
    ).replace(
      "Peter: Exactly. The prospect fills it, you close it.",
      "Peter: The overlay suggests prompts before you even ask.",
    );
    const issues = validateGeneratedScript(dense, {
      brandPattern: /\bcluely\b/i,
      forbiddenPatterns: [],
      claimCaps: [cap],
    });
    assert.ok(issues.some((i) => /claim density/.test(i)), issues.join("; "));
    const clean = validateGeneratedScript(GOOD_SCRIPT, {
      brandPattern: /\bcluely\b/i,
      forbiddenPatterns: [],
      claimCaps: [cap],
    });
    assert.ok(!clean.some((i) => /claim density/.test(i)), clean.join("; "));
  });

  it("similarity is high for near-duplicates and low for distinct scripts", () => {
    const a = shingles(GOOD_SCRIPT);
    const nearDupe = shingles(GOOD_SCRIPT.replace("Monday's call", "Tuesday's call"));
    const distinct = shingles(
      "Peter: Language walls hide the best trades from English Twitter. Stewie: So the alpha is just... in Korean? Peter: Ranked traders surface it hours earlier on the feed.",
    );
    assert.ok(scriptSimilarity(a, nearDupe) > 0.6, `near-dupe ${scriptSimilarity(a, nearDupe)}`);
    assert.ok(scriptSimilarity(a, distinct) < 0.1, `distinct ${scriptSimilarity(a, distinct)}`);
  });
});

describe("json workbook input", () => {
  it("parses generate-scripts output with start/limit filters", () => {
    const raw = JSON.stringify({
      companyId: "cluely",
      scripts: [
        { number: 1, angle: "a", script: "Peter: one" },
        { number: 2, angle: "b", script: "Peter: two" },
        { number: 3, angle: "c", script: "Peter: three" },
      ],
    });
    const rows = readJsonScripts(raw, { start: 2, limit: 5 });
    assert.deepEqual(rows.map((r) => r.number), [2, 3]);
    const bare = readJsonScripts(JSON.stringify([{ angle: "x", script: "Peter: hi" }]), { start: 1, limit: 5 });
    assert.equal(bare[0].number, 1);
  });
});

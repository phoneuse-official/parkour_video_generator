import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  exclusiveQueueBatchKey,
  exclusiveUtcDayKey,
  isExclusiveUtcDayKey,
} from "../lib/exclusiveJobTypes";
import {
  exclusiveAvoidHookLedgerEntries,
  exclusiveHookFamilyIndex,
  sourceFreeInventoryRetryGuidanceByAngle,
} from "../lib/scriptGeneration";

describe("A7(c) hook family seeding", () => {
  it("preserves the legacy attempt-index rotation without a seed", () => {
    assert.equal(exclusiveHookFamilyIndex({ attempt: 1, hookStyleCount: 7 }), 0);
    assert.equal(exclusiveHookFamilyIndex({ attempt: 2, hookStyleCount: 7 }), 1);
    assert.equal(exclusiveHookFamilyIndex({ attempt: 8, hookStyleCount: 7 }), 0);
  });

  it("spreads fleet-wide attempt 1 across families when seeded by script number", () => {
    const attemptOneFamilies = [1, 2, 3, 4].map((scriptNumber) =>
      exclusiveHookFamilyIndex({ attempt: 1, hookStyleCount: 7, scriptNumberSeed: scriptNumber }),
    );
    assert.deepEqual(attemptOneFamilies, [0, 1, 2, 3]);
    // Retries still advance from the seeded start.
    assert.equal(
      exclusiveHookFamilyIndex({ attempt: 2, hookStyleCount: 7, scriptNumberSeed: 3 }),
      3,
    );
  });
});

describe("A7(b) company-scoped avoid window", () => {
  const ledger = [
    { companyId: "dapital", hook: "dapital hook" },
    { companyId: "cluely", hook: "cluely hook" },
    { companyId: "dapital", hook: "another dapital hook" },
  ];

  it("keeps the global window for legacy callers", () => {
    assert.equal(exclusiveAvoidHookLedgerEntries(ledger, "dapital", false).length, 3);
  });

  it("scopes the window to the job's company for per-job authoring", () => {
    const scoped = exclusiveAvoidHookLedgerEntries(ledger, "dapital", true);
    assert.deepEqual(scoped.map((entry) => entry.hook), ["dapital hook", "another dapital hook"]);
  });
});

describe("A7(a) hook-clash retry guidance", () => {
  const clashReason = 'hook too close to an existing hook ("Bro your portfolio is a crime scene")';
  const rejected = [{ angle: "G01 — test", reasons: [clashReason] }];

  it("echoes the clashing hook text for per-job authoring", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      rejected,
      ["G01"],
      ["ALPHA"],
      { echoHookClashes: true },
    );
    assert.match(guidance, /Bro your portfolio is a crime scene/);
    assert.match(guidance, /HOOK-DEDUP REJECTION/);
    assert.match(guidance, /keep the receipted event and facts but change the entry point/i);
    assert.match(guidance, /move those exact facts to later turns/i);
    assert.match(guidance, /Never fabricate a replacement subject/i);
  });

  it("removes invented named roast targets from evergreen retry drafts", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{
        angle: "G41 — test",
        reasons: [
          "strict source-free production copy must keep audience CTA actions on fixed line 12 only (extra CTA on line 11)",
          "inventory attacks or insults a named third party instead of discussing the receipted event neutrally",
        ],
      }],
      ["G41"],
      ["ALPHA"],
      { echoHookClashes: true },
    );
    assert.match(guidance, /Turn 11 must not ask the viewer to comment, share, send, tell, download, follow/i);
    assert.match(guidance, /do not invent or name any third-party person, handle, company, or platform/i);
    assert.match(guidance, /aim every insult or roast at Stewie/i);
  });

  it("keeps a receipted topic subject while neutralizing named-party attacks", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{
        angle: "G41 — test",
        reasons: [
          "inventory attacks or insults a named third party instead of discussing the receipted event neutrally",
        ],
      }],
      ["G41"],
      ["ALPHA"],
      { echoHookClashes: true, topicBoundAngleIds: ["G41"] },
    );
    assert.match(guidance, /Keep every named third party neutral/i);
    assert.match(guidance, /Joke about the documented event/i);
    assert.doesNotMatch(guidance, /do not invent or name any third-party/i);
  });

  it("turns topic numeric binding and return-promise failures into literal rewrite actions", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{
        angle: "G51 — Moscow mining ban",
        reasons: [
          "source-free inventory promises the viewer a return, a guaranteed gain, or a universal success rate",
          "topic-bound script attaches a FACTS number to something the FACTS never counted: 2032, 1",
        ],
      }],
      ["G51"],
      ["ALPHA"],
      { echoHookClashes: true, topicBoundAngleIds: ["G51"] },
    );
    assert.match(guidance, /no you will profit, double, win, get hired, or walk away richer/i);
    assert.match(guidance, /exact original digits and punctuation/i);
    assert.match(guidance, /288% and \$2\.03 billion/i);
    assert.match(guidance, /preserves the exact counted noun, complete unit, qualifier, and direction/i);
    assert.match(guidance, /Never reuse a FACTS number as a joke, metaphor, calendar prop, ranking, or count of a different object/i);
    assert.match(guidance, /mechanism-paradox hook may lead before the exact FACTS appear later/i);
  });

  it("preserves an evergreen fictional scene while removing unsupported product outcomes", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{
        angle: "G56 — two summaries",
        reasons: [
          "source-free Dapital inventory contains an unsupported capability or performance claim",
          "visual contract: Line 10 makes a literal external claim without a trusted source receipt",
        ],
      }],
      ["G56"],
      ["ALPHA"],
      { echoHookClashes: true },
    );
    assert.match(guidance, /Keep the funny fictional scene/i);
    assert.match(guidance, /Turn 9 must be one prompt-listed canonical Dapital bridge verbatim/i);
    assert.match(guidance, /make the HUMAN compare, reread, notice, decide, or change their mind/i);
    assert.match(guidance, /never say Dapital, it, the app, feed, product, or tool verified, caught, showed, found, tracked, ranked, predicted, remembered, exposed, fixed, or produced anything/i);
  });

  it("does not resurrect the canonical CTA while retrying a content-only topic", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{
        angle: "G43 — test",
        reasons: [
          "semantic dialogue review failed: Turn 12 uses a prohibited comment CTA; the zero-ad override requires an editorial ending",
        ],
      }],
      ["G43"],
      ["ALPHA"],
      { echoHookClashes: true, contentOnlyAngleIds: ["G43"] },
    );
    assert.match(guidance, /reserved topic slot is content-only/i);
    assert.match(guidance, /zero-ad content-only script/i);
    assert.match(guidance, /no comment, download, share, follow/i);
    assert.doesNotMatch(guidance, /primary canonical CTA token remains/i);
    assert.doesNotMatch(guidance, /canonical brand and CTA bodies remain mandatory/i);
  });

  it("keeps mixed topic batches explicit about which Gxx owns a CTA", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{ angle: "G43 — no ad", reasons: ["prohibited comment CTA under the zero-ad override"] }],
      ["G42", "G43"],
      ["ALPHA"],
      { contentOnlyAngleIds: ["G43"] },
    );
    assert.match(guidance, /integration style independently/i);
    assert.match(guidance, /content-only slots use no brand or audience-action CTA/i);
    assert.match(guidance, /Apply prompt-listed canonical brand and CTA bodies only to the ad-bearing Gxx/i);
  });

  it("keeps legacy guidance free of the new hook echo", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      rejected,
      ["G01"],
      ["ALPHA"],
    );
    assert.doesNotMatch(guidance, /crime scene/);
  });
});

describe("exclusive queue batch key (Q5)", () => {
  it("derives the bare UTC day the python queue stores", () => {
    const dayKey = exclusiveUtcDayKey(new Date("2026-07-28T23:59:59.000Z"));
    assert.equal(dayKey, "2026-07-28");
    assert.equal(isExclusiveUtcDayKey(dayKey), true);
    assert.equal(isExclusiveUtcDayKey("dapital:queue:2026-07-28"), false);
  });

  it("builds the company-scoped composite artifact batchId from the day key", () => {
    assert.equal(exclusiveQueueBatchKey("dapital", "2026-07-28"), "dapital:queue:2026-07-28");
  });
});

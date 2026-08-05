import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  exclusiveQueueBatchKey,
  exclusiveUtcDayKey,
  isExclusiveUtcDayKey,
} from "../lib/exclusiveJobTypes";
import {
  exclusiveAvoidHookLedgerEntries,
  exclusiveEvergreenRetryHookPair,
  exclusiveHistoricalHookClash,
  exclusiveHookFamilyIndex,
  sourceFreeInventoryRetryGuidanceByAngle,
} from "../lib/scriptGeneration";
import { sourceFreeInventoryLexicalIssues } from "../lib/exclusiveSourceFreeLexical";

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
    assert.match(guidance, /Temporarily override the Gxx brief's suggested opener/i);
    assert.match(guidance, /begin with the exact dialogue prefix "Stewie: I"/i);
    assert.match(guidance, /introduce the assigned thesis prop on line 3 or later/i);
    assert.match(guidance, /Never fabricate a replacement third party or external outcome/i);
  });

  it("keeps a topic card's exact factual opener and varies its comedy line", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{ angle: "G21 — live news", reasons: [
        'hook too close to an existing hook ("Stewie: South African lawmakers propose draft rules")',
      ] }],
      ["G21"],
      ["ALPHA"],
      { echoHookClashes: true, topicBoundAngleIds: ["G21"] },
    );
    assert.match(guidance, /requires the exact FACTS opener on line 1/i);
    assert.match(guidance, /keep it there unchanged/i);
    assert.match(guidance, /Make line 2 the new scroll-stopper/i);
    assert.match(guidance, /Never move or weaken the factual opener/i);
    assert.doesNotMatch(guidance, /move those exact facts to later turns/i);
  });

  it("turns a repeated Cluely notes hook into a mechanically distinct line 1", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "cluely",
      [{
        angle: "G08 — live-context clutter",
        reasons: [
          'hook too close to an existing hook ("Your interview notes are stacked like a collapsing binder")',
          "source-free inventory contains an external fact, measured claim, or named source that requires a receipt",
        ],
      }],
      ["G08"],
      ["ALPHA"],
      { echoHookClashes: true },
    );
    assert.match(guidance, /do not reuse or paraphrase the shipped hook's central prop/i);
    assert.match(guidance, /line 1 must contain none of these shipped-hook content tokens/i);
    assert.match(guidance, /interview, notes, stacked, collapsing, binder/i);
    assert.match(guidance, /first-person aftermath confession/i);
    assert.match(guidance, /introduce the assigned thesis prop on line 3 or later/i);
    assert.match(guidance, /Make line 2 Peter's savage or dirty reaction/i);
    assert.match(guidance, /Peter or Stewie's first-person uncertainty, choice, comparison, or direct observation/i);
    assert.match(guidance, /Do not make a panel, interviewer, recruiter, team, audience, people/i);
    assert.match(guidance, /question on my screen/i);
  });

  it("moves a repeated Dapital group-chat thesis out of the replacement hook", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{
        angle: "G25 — Mirror, Mirror",
        reasons: [
          'hook too close to an existing hook ("Stewie: My crypto group chat swears BTC\'s rocketing")',
        ],
      }],
      ["G25"],
      ["ALPHA"],
      { echoHookClashes: true },
    );
    assert.match(guidance, /must not name or imply a source, post, group chat, screenshot/i);
    assert.match(guidance, /introduce the assigned thesis prop on line 3 or later/i);
    assert.match(guidance, /line 1 must contain none of these shipped-hook content tokens:.*crypto.*group.*chat/i);
  });

  it("selects a schema-pinnable Cluely cold open after the production G20 notes clash", () => {
    const historicalHooks = ["Stewie: My notes doc for this meeting is twelve pages long."];
    const pair = exclusiveEvergreenRetryHookPair(
      "cluely",
      "G20",
      [{
        angle: "G20 — twelve pages, zero answers",
        reasons: [
          'hook too close to an existing hook ("Stewie: My notes doc for this meeting is twelve pa")',
        ],
      }],
      historicalHooks,
    );
    assert.ok(pair);
    assert.match(pair.stewie, /^I\b/);
    assert.doesNotMatch(pair.stewie, /notes?|meeting|twelve|pages?/i);
    assert.equal(
      exclusiveHistoricalHookClash(`Stewie: ${pair.stewie}`, historicalHooks, false),
      undefined,
    );
  });

  it("never selects a schema-pinned Dapital pair that fails the unchanged lexical floor", () => {
    for (let index = 0; index < 64; index += 1) {
      const pair = exclusiveEvergreenRetryHookPair(
        "dapital",
        "G25",
        [{
          angle: "G25 — retry",
          reasons: [`hook too close to an existing hook ("old hook ${index}")`],
        }],
        [],
      );
      assert.ok(pair);
      assert.deepEqual(
        sourceFreeInventoryLexicalIssues(
          "dapital",
          `Stewie: ${pair.stewie}\nPeter: ${pair.peter}`,
        ),
        [],
      );
    }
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
    assert.match(guidance, /short literal FACTS clauses/i);
    assert.match(guidance, /Put its name only/i);
    assert.match(guidance, /Peter, Stewie, or their misunderstanding/i);
    assert.match(guidance, /Do not speculate about motives/i);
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

  it("turns the production reverse-split failures into an exact two-character rewrite", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{
        angle: "G31 — Three Shares Walk Into a Blender",
        reasons: [
          "topic-bound script restates a FACTS number with a unit or magnitude the FACTS never used: tripled",
          "semantic dialogue review failed: Turn 1 invents a chat that already has the event wrong; Turn 10 introduces an invented group chat.",
        ],
      }],
      ["G31"],
      ["ALPHA"],
      { topicBoundAngleIds: ["G31"] },
    );
    assert.match(guidance, /Do not infer or calculate a multiplier from a ratio, consolidation, split, reverse split/i);
    assert.match(guidance, /every three shares become one.*does not authorize triple, tripled, triples, tripling, three times, 3x/i);
    assert.match(guidance, /per-share NAV increases.*separate qualitative clause/i);
    assert.match(guidance, /keep authorized numbers exclusively in the exact factual opener and the one contract-designated literal mechanism turn/i);
    assert.match(guidance, /Turns 2-7.*no digit, spelled-out number, ordinal, fraction, ratio, multiplier word/i);
    assert.match(guidance, /even as a negation such as 'not tripling\.?'/i);
    assert.doesNotMatch(guidance, /Rebuild around one clear cast and source chain/i);
    assert.match(guidance, /do not invent a post, screenshot, message, group chat, source artifact/i);
    assert.match(guidance, /Open with the direct FACTS event/i);
    assert.match(guidance, /Peter privately misunderstanding that event and Stewie roasting Peter's private metaphor/i);
    assert.match(guidance, /reserve the full factual correction for the single contract-designated mechanism turn/i);
    assert.match(guidance, /character-only reactions must mention no named event participant/i);
    assert.match(guidance, /must not attribute a motive, attitude, flex, trick/i);
    assert.match(guidance, /Never claim that an invented group, source, or artifact reported, discussed, copied, misunderstood, or reacted/i);
  });

  it("keeps an early numeric correction alive through the full five-attempt envelope", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [
        {
          angle: "G31 — first",
          reasons: ["topic-bound script restates a FACTS number with a unit or magnitude the FACTS never used: tripling"],
        },
        ...["second", "third", "fourth", "fifth"].map((name) => ({
          angle: `G31 — ${name}`,
          reasons: [`semantic dialogue review failed: ${name} structural issue`],
        })),
      ],
      ["G31"],
      ["ALPHA"],
      { topicBoundAngleIds: ["G31"] },
    );
    assert.match(guidance, /does not authorize triple, tripled, triples, tripling/i);
    assert.match(guidance, /not tripling/i);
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

  it("turns the production Cluely news-scene rejection into a live event-answer rewrite", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "cluely",
      [{
        angle: "G01 — Brand Trip Cred vs Backlash Substance",
        reasons: [
          "semantic dialogue review failed: The scene is a postmortem about yesterday's interview rather than an active high-pressure interview or live question.",
          "The script introduces a private influencer trip, but the provided facts support only a luxury trip. That unsupported event detail is a material factual fabrication.",
        ],
      }],
      ["G01"],
      ["CALL"],
      { topicBoundAngleIds: ["G01"] },
    );
    assert.match(guidance, /documented event inside one active live call, interview, meeting, or negotiation/i);
    assert.match(guidance, /Turn 1 must plainly say the other person just asked about the documented event/i);
    assert.match(guidance, /never leave the live question implicit/i);
    assert.match(guidance, /Turn 2 must directly roast words or reasoning actually present in turn 1/i);
    assert.match(guidance, /Turn 1 may be a clean, sharp factual setup/i);
    assert.match(guidance, /directly roast words or reasoning actually present in turn 1/i);
    assert.match(guidance, /never invent a comparison Stewie did not make/i);
    assert.match(guidance, /aimed at Stewie's answer, panic, or reasoning/i);
    assert.match(guidance, /never target the real people in the report/i);
    assert.match(guidance, /invented favor, payment, invitation term, venue, motive, relationship, or conduct/i);
    assert.match(guidance, /Treat the brief's mechanism, comedy axis, and closer as editorial lenses/i);
    assert.match(guidance, /extra interpretation explicitly in Peter's or Stewie's opinion/i);
    assert.match(guidance, /use no digits, spelled-out counts, ordinals, or personal scene counts/i);
    assert.match(guidance, /cause-to-reaction chain before the product appears/i);
    assert.match(guidance, /lines 10-11 for Stewie to finish that same answer/i);
    assert.match(guidance, /Do not retreat into yesterday's interview, a postmortem, generic composure advice/i);
    assert.match(guidance, /Delete every event adjective, venue detail, relationship, motive, privacy\/data claim/i);
    assert.match(guidance, /not literal authority in this Gxx FACTS block/i);
  });

  it("turns a mild Cluely semantic rejection into a bounded savage rewrite", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "cluely",
      [{
        angle: "G13 — Ambush Follow-Up",
        reasons: [
          "semantic dialogue review failed: Turns 1-2 do not deliver the required crude, dirty, or savage hook; dummy is too mild.",
          "Turns 3-8 are mostly clean process narration and light teasing.",
          "source-free inventory contains an external fact, measured claim, or named source that requires a receipt",
        ],
      }],
      ["G13"],
      ["CALL"],
    );
    assert.match(guidance, /front half failed the retention voice/i);
    assert.match(guidance, /line 2 an unmistakably savage roast or dirty double meaning/i);
    assert.match(guidance, /turns 3-8 escalate that same embarrassment/i);
    assert.match(guidance, /do not invent a panel, interviewer, recruiter, client, company, audience, policy, quote, or outcome/i);
    assert.match(guidance, /rewrite every rejected factual line as Peter or Stewie's first-person uncertainty/i);
  });

  it("turns a topic semantic overreach into an exact FACTS-only third attempt", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "cluely",
      [{
        angle: "G01 — Superblocks moves out",
        reasons: [
          "semantic dialogue review failed: Line 1 materially misstates the event; line 7 claims the app can hop between models, a broader consequence than the supplied facts establish and an unestablished premise",
        ],
      }],
      ["G01"],
      ["CALL"],
      { topicBoundAngleIds: ["G01"], contentOnlyAngleIds: ["G01"] },
    );
    assert.match(guidance, /State only the exact supported subject-verb-object relationship/i);
    assert.match(guidance, /Do not convert 'a step toward decoupling apps from models' into model swapping/i);
    assert.match(guidance, /model independence, optional models, company lock-in, customer benefit/i);
    assert.match(guidance, /Analogies may illustrate the supported relationship/i);
    assert.match(guidance, /may not add what the app, model, company, or participant can do next/i);
  });

  it("echoes the zero-number Cluely failure as a factual-count deletion", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "cluely",
      [{
        angle: "G01 — App Freedom or Cloud Chains",
        reasons: ["topic-bound Cluely script uses counts absent from its FACTS receipts: cardinal:1, cardinal:2"],
      }],
      ["G01"],
      ["CALL"],
      { topicBoundAngleIds: ["G01"] },
    );
    assert.match(guidance, /FACTS contain no authorized count/i);
    assert.match(guidance, /including character jokes/i);
    assert.match(guidance, /do not swap one count for another/i);
    assert.match(guidance, /make the comedy nonnumeric/i);
  });

  it("keeps a Cluely zero-ad topic editorial instead of inventing product-fit pressure", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "cluely",
      [{
        angle: "G09 — Editorial event",
        reasons: ["semantic dialogue review failed: no active high-pressure interview"],
      }],
      ["G09"],
      ["CALL"],
      { topicBoundAngleIds: ["G09"], contentOnlyAngleIds: ["G09"] },
    );
    assert.match(guidance, /zero-ad editorial content/i);
    assert.match(guidance, /fixed information layout/i);
    assert.match(guidance, /Turns 2-8 are one escalating Peter\/Stewie-owned hypothetical comedy bit/i);
    assert.match(guidance, /Turn 9 is the only mechanism explanation/i);
    assert.match(guidance, /Turns 10-11 are character-only punchlines/i);
    assert.match(guidance, /do not invent a live interview, call, meeting, or product-fit scene/i);
    assert.match(guidance, /I, you, Peter, or Stewie/i);
    assert.match(guidance, /I'd, imagine if, or if Peter tried/i);
    assert.match(guidance, /hypothetical reaction, prank, group-chat embarrassment, or personal consequence/i);
    assert.match(guidance, /every analogy or comedy line.*Peter, Stewie, I, or you the grammatical subject/i);
    assert.match(guidance, /AWS snuck an app in.*Superblocks is squatting.*Amazon holds every key/i);
    assert.match(guidance, /If Peter tried to move an app into his basement/i);
    assert.match(guidance, /do not write it as something the rule already caused, changed, exposed, outlawed, or punished/i);
    assert.match(guidance, /Do not turn that filler into a claim about people, users, companies, platforms, regulators, bad actors, the internet, the industry/i);
    assert.doesNotMatch(guidance, /Turn 1 must plainly say the other person just asked about the documented event/i);
  });

  it("uses a factual line 1 plus an event-specific line 2 as the zero-ad hook", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "cluely",
      [{
        angle: "G02 — EU labels",
        reasons: ["semantic dialogue review failed: Line 1 lacks the concrete number or paradox curiosity requirement and is a number-free summary"],
      }],
      ["G02"],
      ["CALL"],
      { topicBoundAngleIds: ["G02"], contentOnlyAngleIds: ["G02"] },
    );
    assert.match(guidance, /first two turns form the 0-2s curiosity hook together/i);
    assert.match(guidance, /line 1 may state the exact supported event cleanly/i);
    assert.match(guidance, /line 2 must immediately deliver a specific funny inversion/i);
    assert.match(guidance, /Do not fabricate a number, consequence, or stronger legal\/technical claim/i);
  });

  it("converts unsupported zero-ad generalizations into character-owned fiction", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "cluely",
      [{ angle: "G02 — EU labels", reasons: ["semantic dialogue review failed: users will stop getting duped is unsupported by FACTS"] }],
      ["G02"],
      ["CALL"],
      { topicBoundAngleIds: ["G02"], contentOnlyAngleIds: ["G02"] },
    );
    assert.match(guidance, /convert generalized filler into an explicitly Peter\/Stewie-owned counterfactual/i);
    assert.match(guidance, /use I'd, imagine if, or if Peter tried/i);
    assert.match(guidance, /do not say the documented rule actually caused, exposed, outlawed, or punished that event/i);
    assert.match(guidance, /aim to make easier to identify.*must be labeled, illegal, flagged, a violation, enforced, fined, guaranteed identifiable/i);
    assert.match(guidance, /people, users, companies, platforms, regulators, bad actors, the internet, the industry, and real participants may not acquire an invented behavior or outcome/i);
  });

  it("bounds an offshore-suitcase comedy seed after a fabricated customs rejection", () => {
    const guidance = sourceFreeInventoryRetryGuidanceByAngle(
      "dapital",
      [{
        angle: "G12 — Offshore Crypto Draft Rules",
        reasons: [
          "semantic dialogue review failed: The draft invents TSA tasering, bribing customs, a customs dog, and a flagged package around a suitcase-smuggling premise.",
        ],
      }],
      ["G12"],
      ["ALPHA"],
      { topicBoundAngleIds: ["G12"], contentOnlyAngleIds: ["G12"] },
    );
    assert.match(guidance, /only Peter's private, obviously fictional misunderstanding of the word offshore/i);
    assert.match(guidance, /Keep the joke indoors and inside the two-character scene/i);
    assert.match(guidance, /own toy coin or wallet in his own suitcase/i);
    assert.match(guidance, /Do not introduce TSA, an airport, a border, customs officers/i);
    assert.match(guidance, /dogs, bribes, searches, seizures, arrests, tasers, flagged packages/i);
    assert.match(guidance, /reserve the literal authorized-provider and FinSurv mechanism for its fixed mechanism turn/i);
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

describe("topic-card factual opener dedup", () => {
  const script = [
    "Stewie: South African lawmakers propose draft rules for offshore crypto transfers.",
    "Peter: Imagine if I packed my toy wallet a tiny passport.",
  ].join("\n");
  const shipped = ["Stewie: South African lawmakers propose draft rules for offshore crypto transfers."];

  it("does not reject a signed topic script solely for its required factual opener", () => {
    assert.equal(exclusiveHistoricalHookClash(script, shipped, true), undefined);
  });

  it("retains first-line collision protection for evergreen scripts", () => {
    assert.equal(exclusiveHistoricalHookClash(script, shipped, false), shipped[0]);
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

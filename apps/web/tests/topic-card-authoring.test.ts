import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { ExclusiveGoldenProductionAssignment } from "@/lib/exclusiveGoldenCorpus";
import type { ExclusiveScriptGenerationProvenance } from "@/lib/exclusiveScriptProvenance";
import type { ExclusiveVisualContract } from "@/lib/exclusiveVisualContract";
import { classifyExclusiveVisualExpectation } from "@/lib/exclusiveVisualContract";
import {
  stampIntegrationStyle,
  type ExclusiveScriptPhaseOutput,
} from "@/lib/exclusiveWorkerScriptPhase";
import {
  inventoryDialogueReviewPrompt,
  reviewSourceFreeInventoryDialogue,
  strictCompanyScriptsAnthropicSchema,
  validateStrictSourceFreeCanonicalCopy,
  validateStrictSourceFreeWriterSlots,
  validateSourceFreeInventoryClaims,
} from "@/lib/scriptGeneration";
import {
  applyExclusiveTopicCardAssignments,
  buildExclusiveTopicAssignmentBrief,
  exclusiveGoldenBriefWithIntegrationStyle,
  exclusiveNewsRatio,
  exclusiveTopicSlotRank,
  isExclusiveTopicSlot,
  loadFreshExclusiveTopicCardFile,
  topicReceiptIds,
  topicReceiptBindings,
  validateTopicBoundScriptFacts,
} from "@/lib/topicCardAuthoring";
import {
  TOPIC_CARD_SCHEMA_VERSION,
  TOPIC_SEMANTIC_FIDELITY_CONTRACT_VERSION,
  type TopicCard,
  type TopicCardFile,
} from "@/lib/topicCards/topicCardSchema";

const TOPIC_ENV_KEYS = [
  "PARKOURFORGE_TOPIC_CARDS",
  "PARKOURFORGE_TOPIC_CARDS_DIR",
  "PARKOURFORGE_NEWS_RATIO",
  "PARKOURFORGE_NEWS_RATIO_CLUELY",
  "PARKOURFORGE_NEWS_RATIO_DAPITAL",
  "PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_CLUELY",
  "PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_DAPITAL",
] as const;

async function withTopicEnv(
  overrides: Partial<Record<(typeof TOPIC_ENV_KEYS)[number], string>>,
  run: () => Promise<void>,
): Promise<void> {
  const saved = new Map<string, string | undefined>(
    TOPIC_ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  try {
    for (const key of TOPIC_ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) process.env[key] = value;
    }
    await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function goldenAssignments(count: number): ExclusiveGoldenProductionAssignment[] {
  return Array.from({ length: count }, (_, index) => ({
    number: index + 1,
    referenceId: `G${String(index + 1).padStart(2, "0")}`,
    brief: [
      `G${String(index + 1).padStart(2, "0")}: SCRIPT THESIS — golden thesis ${index + 1}`,
      "EXPLANATORY ANGLE: golden angle",
      "PRODUCT ROLE IN THIS STORY: golden product role",
    ].join("\n"),
  }));
}

function topicFixture(params: {
  topicId: string;
  grade: "screenshot" | "text_only";
  factCount?: number;
}): TopicCard {
  const factCount = params.factCount ?? 2;
  return {
    topic_id: params.topicId,
    headline: `Solana ETF filings entered the review clock for ${params.topicId}.`,
    score: 0.8,
    curiosity_seed: "three filings in five days while price went sideways",
    comedy_axis: "Stewie thinks filings pump price today; Peter drags him with the approval-lag mechanism.",
    mechanism: "an ETF filing starts a fixed review clock, so supply demand only shifts at approval, not at filing.",
    closer: "Filing week is either the last cheap week or pure bait — pick a side.",
    niche_frame: "crypto",
    integration_style_weights: { receipt: 0.4, cameo: 0.25, punchline: 0.2, none: 0.15 },
    facts: Array.from({ length: factCount }, (_, index) => ({
      fact_id: `${params.topicId}-f${index + 1}`,
      claim: `Filing count reached ${index + 3} on Tuesday`,
      source_name: "CoinDesk",
      source_url: "https://www.coindesk.com/example",
      excerpt: "Filing count reached record levels this week",
      retrieved_at: new Date().toISOString(),
      receipt_grade: params.grade,
      ...(params.grade === "screenshot" ? { proof_asset_id: `asset-${index}` } : {}),
    })),
  };
}

function cardFixture(
  companyId: "dapital" | "cluely",
  topics: TopicCard[],
  harvestedAt = new Date().toISOString(),
): TopicCardFile {
  return {
    schema: TOPIC_CARD_SCHEMA_VERSION,
    semantic_fidelity_contract: TOPIC_SEMANTIC_FIDELITY_CONTRACT_VERSION,
    companyId,
    harvestedAt,
    topics,
  };
}

async function writeCard(dir: string, card: TopicCardFile): Promise<void> {
  const dateKey = new Date(Date.parse(card.harvestedAt)).toISOString().slice(0, 10);
  await writeFile(
    path.join(dir, `${card.companyId}-${dateKey}.json`),
    JSON.stringify(card),
    "utf8",
  );
}

describe("topic-card authoring flag-off neutrality (L0)", () => {
  it("returns the assignment array object-identical with zero bindings when the flag is unset or 0", async () => {
    const assignments = goldenAssignments(3);
    for (const flag of [undefined, "0"]) {
      await withTopicEnv(
        {
          ...(flag === undefined ? {} : { PARKOURFORGE_TOPIC_CARDS: flag }),
          // A nonexistent dir would throw if the loader ran; flag-off must
          // never touch the filesystem.
          PARKOURFORGE_TOPIC_CARDS_DIR: "/nonexistent/topic-cards",
        },
        async () => {
          const result = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments,
          });
          assert.equal(result.assignments, assignments);
          assert.equal(result.bindings.size, 0);
        },
      );
    }
  });

  it("keeps the review prompt byte-identical when no topic options are passed", () => {
    const scripts = ["Stewie: One.\nPeter: Two.", "Stewie: Three.\nPeter: Four."];
    const bare = inventoryDialogueReviewPrompt("cluely", scripts);
    assert.equal(bare, inventoryDialogueReviewPrompt("cluely", scripts, {}));
    assert.equal(bare, inventoryDialogueReviewPrompt("cluely", scripts, { topicBound: [] }));
    assert.ok(!bare.includes("TOPIC-BOUND FOUR-HOOK RUBRIC"));
    assert.ok(!bare.includes("FACTS]"));
  });

  it("keeps the claims gate identical when options are omitted or empty", () => {
    const script = [
      "Stewie: My chart summary fell apart on the call again.",
      "Peter: The report says the pass rate dropped 14 percent last month.",
      "Stewie: That is where Cluely keeps relevant live context organized while I answer.",
      "Peter: Comment CALL and I'll send you the best way to hop on.",
    ].join("\n");
    const brandPattern = /\b(Cluely)\b/i;
    assert.deepEqual(
      validateSourceFreeInventoryClaims("cluely", script, brandPattern, ["CALL"]),
      validateSourceFreeInventoryClaims("cluely", script, brandPattern, ["CALL"], {}),
    );
  });
});

describe("topic-card assignment swap (L2/L3)", () => {
  it("quarantines a topic whose editorial seed changes a FACTS qualifier", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "topic-card-numeric-conflict-"));
    try {
      const conflicting = topicFixture({ topicId: "bad-topic", grade: "text_only" });
      conflicting.headline = "SpaceX AI revenue triples to $2.6 billion.";
      conflicting.curiosity_seed = "$2.6 billion: SpaceX AI revenue tripled from last year.";
      conflicting.mechanism = "SpaceX AI revenue grew through compute deals.";
      conflicting.facts = [{
        fact_id: "bad-topic-f1",
        claim: "SpaceX AI revenue grew more than three times to $2.6 billion.",
        source_name: "The Verge",
        source_url: "https://www.theverge.com/example",
        excerpt: "Revenue grew more than three times to $2.6 billion from the year before.",
        retrieved_at: new Date().toISOString(),
        receipt_grade: "text_only",
      }];
      const usable = topicFixture({ topicId: "good-topic", grade: "text_only" });
      await writeCard(dir, cardFixture("cluely", [conflicting, usable]));
      await withTopicEnv(
        {
          PARKOURFORGE_TOPIC_CARDS: "1",
          PARKOURFORGE_TOPIC_CARDS_DIR: dir,
          PARKOURFORGE_NEWS_RATIO_CLUELY: "1",
        },
        async () => {
          const result = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments: goldenAssignments(2),
          });
          assert.equal(result.bindings.get(1)?.topic?.topicId, "good-topic");
          assert.equal(result.bindings.get(2)?.topic?.topicId, "good-topic");
          assert.ok(!result.assignments.some((assignment) => assignment.brief.includes("tripled from last year")));
        },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("swaps the deterministic ratio share round-robin over topics and binds receipts", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "topic-cards-"));
    try {
      await writeCard(dir, cardFixture("cluely", [
        topicFixture({ topicId: "topic-a", grade: "screenshot", factCount: 6 }),
        topicFixture({ topicId: "topic-b", grade: "text_only" }),
      ]));
      await withTopicEnv(
        {
          PARKOURFORGE_TOPIC_CARDS: "1",
          PARKOURFORGE_TOPIC_CARDS_DIR: dir,
          PARKOURFORGE_NEWS_RATIO_CLUELY: "0.5",
        },
        async () => {
          const assignments = goldenAssignments(10);
          const result = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments,
          });
          assert.equal(result.assignments.length, 10);
          // Numbers 1-5 are topic slots at ratio 0.5; 6-10 stay golden.
          for (const assignment of result.assignments) {
            const binding = result.bindings.get(assignment.number);
            assert.ok(binding, `binding for #${assignment.number}`);
            assert.equal(
              assignment.referenceId,
              assignments[assignment.number - 1].referenceId,
            );
            if (isExclusiveTopicSlot(assignment.number, 0.5)) {
              assert.equal(binding.hookFamily, "curiosity_gap");
              assert.ok(binding.topic);
              assert.equal(binding.topic.openingClaim, "three filings in five days while price went sideways");
              assert.equal(binding.topic.closingClaim, "Filing week is either the last cheap week or pure bait — pick a side.");
              assert.match(assignment.brief, /^G\d{2}: SCRIPT THESIS — Solana ETF filings/);
              assert.ok(assignment.brief.includes("EXPLANATORY ANGLE:"));
              assert.ok(assignment.brief.includes("COMEDY AXIS:"));
              assert.ok(assignment.brief.includes("CLOSER:"));
              assert.ok(assignment.brief.includes("PRODUCT ROLE IN THIS STORY ("));
              assert.ok(assignment.brief.includes("HARD FLOOR:"));
            } else {
              assert.equal(binding.hookFamily, "golden_reference");
              assert.equal(binding.topic, undefined);
              const original = assignments[assignment.number - 1].brief;
              assert.ok(assignment.brief.startsWith(original));
              assert.match(assignment.brief, /\nPRODUCT INTEGRATION STYLE \((receipt|cameo|punchline|none)\): /);
            }
          }
          // Round-robin: slots 1,3,5 take topic-a; 2,4 take topic-b.
          assert.equal(result.bindings.get(1)?.topic?.topicId, "topic-a");
          assert.equal(result.bindings.get(2)?.topic?.topicId, "topic-b");
          assert.equal(result.bindings.get(3)?.topic?.topicId, "topic-a");
          // L3: all-screenshot topic carries fact ids + [receipt:] tags.
          const l3 = result.bindings.get(1)!;
          assert.deepEqual(l3.topic!.receiptIds, [
            "topic-a-f1", "topic-a-f2", "topic-a-f3", "topic-a-f4", "topic-a-f5",
          ]);
          assert.equal(l3.topic!.receipts.length, 5);
          assert.equal(l3.topic!.factClaims.length, 5);
          assert.ok(l3.topic!.factClaims[0]?.includes("SOURCE EXCERPT: Filing count reached record levels this week"));
          assert.ok(!result.assignments[0].brief.includes("topic-a-f6"));
          assert.equal(l3.topic!.receiptGrade, "screenshot");
          assert.ok(result.assignments[0].brief.includes("[receipt:topic-a-f1]"));
          assert.ok(result.assignments[0].brief.includes("SOURCE EXCERPT: Filing count reached record levels this week"));
          assert.ok(result.assignments[0].brief.includes("never invent, round, or extend a stat"));
          assert.ok(result.assignments[0].brief.includes("Copy numeric tokens with their original digits and punctuation"));
          assert.ok(result.assignments[0].brief.includes("288% and $2.03 billion"));
          assert.ok(result.assignments[0].brief.includes("Preserve the complete unit"));
          assert.ok(result.assignments[0].brief.includes("never turn a narrow failure"));
          // L2: text_only topic has no receipt ids, but its FACTS are still
          // literally speakable — the receipt burden was removed, so the brief
          // no longer tells the writer to avoid numbers, dates, and names.
          const l2 = result.bindings.get(2)!;
          assert.deepEqual(l2.topic!.receiptIds, []);
          assert.equal(l2.topic!.receiptGrade, "text_only");
          assert.ok(!result.assignments[1].brief.includes("narrative-grade"));
          assert.ok(!result.assignments[1].brief.includes("do NOT state literal numbers"));
          assert.ok(result.assignments[1].brief.includes("never invent, round, or extend a stat"));
          assert.ok(result.assignments[1].brief.includes("Copy numeric tokens with their original digits and punctuation"));
          assert.ok(result.assignments[1].brief.includes("may be stated literally"));
          assert.ok(!result.assignments[1].brief.includes("[receipt:"));
          // Deterministic re-run.
          const rerun = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments,
          });
          assert.deepEqual(rerun.assignments, result.assignments);
          assert.deepEqual([...rerun.bindings], [...result.bindings]);
        },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not reset the topic round-robin when the worker authors one job per call", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "topic-card-per-job-rank-"));
    const topics = ["topic-a", "topic-b", "topic-c", "topic-d"]
      .map((topicId) => topicFixture({ topicId, grade: "text_only" }));
    try {
      await writeCard(dir, cardFixture("dapital", topics));
      await withTopicEnv(
        {
          PARKOURFORGE_TOPIC_CARDS: "1",
          PARKOURFORGE_TOPIC_CARDS_DIR: dir,
          PARKOURFORGE_NEWS_RATIO_DAPITAL: "0.3",
        },
        async () => {
          const assignment = (number: number): ExclusiveGoldenProductionAssignment => ({
            number,
            referenceId: `G${number}`,
            brief: `G${number}: SCRIPT THESIS — golden`,
          });
          const separately = await Promise.all(
            [1101, 1102, 1103].map(async (number) =>
              applyExclusiveTopicCardAssignments({
                companyId: "dapital",
                assignments: [assignment(number)],
              })
            ),
          );
          assert.deepEqual(
            separately.map((result, index) =>
              result.bindings.get(1101 + index)?.topic?.topicId
            ),
            ["topic-c", "topic-d", "topic-a"],
          );
          const batched = await applyExclusiveTopicCardAssignments({
            companyId: "dapital",
            assignments: [1101, 1102, 1103].map(assignment),
          });
          assert.deepEqual(
            [1101, 1102, 1103].map((number) =>
              batched.bindings.get(number)?.topic?.topicId
            ),
            ["topic-c", "topic-d", "topic-a"],
          );
        },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps integration styles pinned to the queue batch day across UTC midnight", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "topic-cards-day-seed-"));
    try {
      const harvestedAtMs = Date.now();
      await writeCard(dir, cardFixture("cluely", [
        topicFixture({ topicId: "midnight-topic", grade: "screenshot" }),
      ], new Date(harvestedAtMs).toISOString()));
      await withTopicEnv(
        {
          PARKOURFORGE_TOPIC_CARDS: "1",
          PARKOURFORGE_TOPIC_CARDS_DIR: dir,
          PARKOURFORGE_NEWS_RATIO_CLUELY: "1",
        },
        async () => {
          const assignments = goldenAssignments(20);
          const beforeMidnight = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments,
            nowMs: harvestedAtMs,
            authoringDayKey: "2026-07-31",
          });
          const afterMidnight = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments,
            nowMs: harvestedAtMs + 24 * 60 * 60 * 1000,
            authoringDayKey: "2026-07-31",
          });
          assert.deepEqual(
            [...afterMidnight.bindings].map(([number, binding]) => [number, binding.integrationStyle]),
            [...beforeMidnight.bindings].map(([number, binding]) => [number, binding.integrationStyle]),
          );
        },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never assigns receipt style to a text-only topic that cannot show the original report", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "topic-cards-no-fake-receipt-"));
    try {
      const textOnlyTopic = topicFixture({ topicId: "text-only", grade: "text_only" });
      textOnlyTopic.integration_style_weights = {
        receipt: 1,
        cameo: 0,
        punchline: 0,
        none: 0,
      };
      await writeCard(dir, cardFixture("cluely", [
        textOnlyTopic,
      ]));
      await withTopicEnv(
        {
          PARKOURFORGE_TOPIC_CARDS: "1",
          PARKOURFORGE_TOPIC_CARDS_DIR: dir,
          PARKOURFORGE_NEWS_RATIO_CLUELY: "1",
          PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_CLUELY: "receipt:1",
        },
        async () => {
          const result = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments: goldenAssignments(3),
            authoringDayKey: "2026-08-01",
          });
          for (const binding of result.bindings.values()) {
            assert.equal(binding.topic?.receiptGrade, "text_only");
            assert.equal(binding.integrationStyle, "none");
          }
          assert.ok(result.assignments.every((assignment) =>
            assignment.brief.includes("PRODUCT ROLE IN THIS STORY (none integration)"),
          ));
        },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("degrades to golden briefs when the card is stale or invalid (L1)", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "topic-cards-"));
    try {
      const staleIso = new Date(Date.now() - 40 * 60 * 60 * 1000).toISOString();
      await writeCard(dir, cardFixture("cluely", [
        topicFixture({ topicId: "stale-topic", grade: "screenshot" }),
      ], staleIso));
      await withTopicEnv(
        { PARKOURFORGE_TOPIC_CARDS: "1", PARKOURFORGE_TOPIC_CARDS_DIR: dir },
        async () => {
          assert.equal(await loadFreshExclusiveTopicCardFile("cluely"), null);
          const assignments = goldenAssignments(4);
          const result = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments,
          });
          for (const assignment of result.assignments) {
            const binding = result.bindings.get(assignment.number)!;
            assert.equal(binding.hookFamily, "golden_reference");
            assert.equal(binding.topic, undefined);
            assert.ok(!assignment.brief.includes("SCRIPT THESIS — Solana"));
          }
        },
      );

      // Schema-invalid card (missing mechanism) is treated as missing.
      const invalidTopic = topicFixture({ topicId: "broken", grade: "screenshot" });
      const invalid = cardFixture("cluely", [
        { ...invalidTopic, mechanism: "" } as TopicCard,
      ]);
      await writeCard(dir, invalid);
      await withTopicEnv(
        { PARKOURFORGE_TOPIC_CARDS: "1", PARKOURFORGE_TOPIC_CARDS_DIR: dir },
        async () => {
          assert.equal(await loadFreshExclusiveTopicCardFile("cluely"), null);
        },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("demotes a slot to its golden brief when a card field is not prompt-safe", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "topic-cards-"));
    try {
      const hostile = topicFixture({ topicId: "hostile", grade: "screenshot" });
      await writeCard(dir, cardFixture("cluely", [
        { ...hostile, headline: "line one\u0007 with a control byte" } as TopicCard,
      ]));
      await withTopicEnv(
        {
          PARKOURFORGE_TOPIC_CARDS: "1",
          PARKOURFORGE_TOPIC_CARDS_DIR: dir,
          PARKOURFORGE_NEWS_RATIO_CLUELY: "1",
        },
        async () => {
          const assignments = goldenAssignments(2);
          const result = await applyExclusiveTopicCardAssignments({
            companyId: "cluely",
            assignments,
          });
          // Both slots demote: the golden brief survives untouched and no
          // topic binding is recorded for the demoted numbers.
          assert.equal(result.assignments[0].brief, assignments[0].brief);
          assert.equal(result.bindings.get(1), undefined);
        },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("resolves the news ratio from per-company env with shared fallback and clamping", async () => {
    await withTopicEnv({}, async () => {
      assert.equal(exclusiveNewsRatio("cluely"), 0.6);
      process.env.PARKOURFORGE_NEWS_RATIO = "0.3";
      assert.equal(exclusiveNewsRatio("cluely"), 0.3);
      process.env.PARKOURFORGE_NEWS_RATIO_CLUELY = "0.9";
      assert.equal(exclusiveNewsRatio("cluely"), 0.9);
      assert.equal(exclusiveNewsRatio("dapital"), 0.3);
      process.env.PARKOURFORGE_NEWS_RATIO_CLUELY = "7";
      assert.equal(exclusiveNewsRatio("cluely"), 1);
      process.env.PARKOURFORGE_NEWS_RATIO_CLUELY = "not-a-number";
      assert.equal(exclusiveNewsRatio("cluely"), 0.6);
    });
    assert.equal(isExclusiveTopicSlot(1, 0.6), true);
    assert.equal(isExclusiveTopicSlot(6, 0.6), true);
    assert.equal(isExclusiveTopicSlot(7, 0.6), false);
    assert.equal(isExclusiveTopicSlot(11, 0.6), true);
    assert.equal(isExclusiveTopicSlot(17, 0.6), false);
    assert.equal(isExclusiveTopicSlot(4, 0), false);
    assert.equal(isExclusiveTopicSlot(10, 1), true);
    assert.equal(exclusiveTopicSlotRank(1, 0.3), 0);
    assert.equal(exclusiveTopicSlotRank(2, 0.3), 1);
    assert.equal(exclusiveTopicSlotRank(3, 0.3), 2);
    assert.equal(exclusiveTopicSlotRank(4, 0.3), undefined);
    assert.equal(exclusiveTopicSlotRank(11, 0.3), 3);
    assert.equal(exclusiveTopicSlotRank(12, 0.3), 4);
    assert.equal(exclusiveTopicSlotRank(1101, 0.3), 330);
    assert.equal(exclusiveTopicSlotRank(1113, 0.3), 335);
  });

  it("computes receipt ids only for all-screenshot topics", () => {
    const l3 = topicFixture({ topicId: "l3", grade: "screenshot" });
    assert.deepEqual(topicReceiptIds(l3), ["l3-f1", "l3-f2"]);
    const l2 = topicFixture({ topicId: "l2", grade: "text_only" });
    assert.deepEqual(topicReceiptIds(l2), []);
    const mixed = topicFixture({ topicId: "mx", grade: "screenshot" });
    mixed.facts[1] = { ...mixed.facts[1], receipt_grade: "text_only" };
    delete (mixed.facts[1] as { proof_asset_id?: string }).proof_asset_id;
    assert.deepEqual(topicReceiptIds(mixed), []);
    assert.deepEqual(topicReceiptBindings(l3), [
      { receiptId: "l3-f1", proofAssetId: "asset-0", claim: "Filing count reached 3 on Tuesday" },
      { receiptId: "l3-f2", proofAssetId: "asset-1", claim: "Filing count reached 4 on Tuesday" },
    ]);
    assert.deepEqual(topicReceiptBindings(mixed), []);
    const bounded = topicFixture({ topicId: "bounded", grade: "screenshot", factCount: 6 });
    bounded.facts[5] = { ...bounded.facts[5], receipt_grade: "text_only" };
    delete (bounded.facts[5] as { proof_asset_id?: string }).proof_asset_id;
    assert.deepEqual(topicReceiptIds(bounded), [
      "bounded-f1", "bounded-f2", "bounded-f3", "bounded-f4", "bounded-f5",
    ]);
    assert.equal(topicReceiptBindings(bounded).length, 5);
  });

  it("keeps the Gxx-prefixed labeled-line brief shape for both brief builders", () => {
    const brief = buildExclusiveTopicAssignmentBrief({
      referenceId: "G07",
      topic: topicFixture({ topicId: "shape", grade: "screenshot" }),
      integrationStyle: "punchline",
    });
    assert.match(brief, /^G07: SCRIPT THESIS — /);
    assert.ok(brief.includes("PRODUCT ROLE IN THIS STORY (punchline integration):"));
    assert.match(brief, /DAPITAL TOPIC INFORMATION LAYOUT/);
    assert.match(brief, /turn 8 is the only literal mechanism explanation/i);
    assert.match(brief, /turn 9 is the fixed canonical Dapital bridge/i);
    const noNumberTopic = topicFixture({ topicId: "no-number", grade: "text_only", factCount: 1 });
    noNumberTopic.headline = "Draft rules route offshore crypto through authorized providers";
    noNumberTopic.curiosity_seed = "A proposed rule adds an authorized-provider checkpoint";
    noNumberTopic.facts[0] = {
      ...noNumberTopic.facts[0]!,
      claim: "A draft rule proposes routing offshore crypto through an authorized provider",
      excerpt: "The draft also proposes reporting the transfer to FinSurv",
    };
    const noNumberBrief = buildExclusiveTopicAssignmentBrief({
      companyId: "dapital",
      referenceId: "G08",
      topic: noNumberTopic,
      integrationStyle: "none",
    });
    assert.match(noNumberBrief, /FACTUAL HOOK PAIR/);
    assert.match(noNumberBrief, /line 1 must state the exact supported event cleanly/i);
    assert.match(noNumberBrief, /Do not invent a number, leak, ban, consequence, or stronger rule/i);
    assert.match(noNumberBrief, /editorial comedy seed, not factual authority/i);
    assert.match(noNumberBrief, /never authorizes an invented venue, official, institution, third party, enforcement action, or consequence/i);
    assert.doesNotMatch(noNumberBrief, /Open line 1 directly on this concrete number or paradox/);
    assert.match(noNumberBrief, /turn 9 is the only literal mechanism explanation/i);
    const golden = exclusiveGoldenBriefWithIntegrationStyle("G01: SCRIPT THESIS — x", "none");
    assert.ok(golden.startsWith("G01: SCRIPT THESIS — x\n"));
    assert.ok(golden.includes("PRODUCT INTEGRATION STYLE (none):"));
    const cluelyReceipt = buildExclusiveTopicAssignmentBrief({
      companyId: "cluely",
      referenceId: "G08",
      topic: topicFixture({ topicId: "cluely-receipt", grade: "screenshot" }),
      integrationStyle: "receipt",
    });
    assert.ok(cluelyReceipt.includes("Cluely is not the news source"));
    assert.ok(cluelyReceipt.includes("CLUELY LIVE-SCENE FIT"));
    assert.match(cluelyReceipt, /Turn 1 must plainly say that the other person just asked about the documented event/i);
    assert.match(cluelyReceipt, /live question may not be implied/i);
    assert.match(cluelyReceipt, /Turn 2 must directly roast words or reasoning actually present in turn 1/i);
    assert.match(cluelyReceipt, /Turn 1 may be a clean, sharp factual setup/i);
    assert.match(cluelyReceipt, /directly roast words or reasoning actually present in turn 1/i);
    assert.match(cluelyReceipt, /never invent a comparison Stewie did not make/i);
    assert.match(cluelyReceipt, /aimed at Stewie's answer, panic, or reasoning/i);
    assert.match(cluelyReceipt, /never target the real people in the report/i);
    assert.match(cluelyReceipt, /invent a favor, payment, invitation term, venue, motive, relationship, or conduct/i);
    assert.match(cluelyReceipt, /mechanism\/comedy\/closer as an editorial lens/i);
    assert.match(cluelyReceipt, /no digits, spelled-out counts, ordinals, or personal scene counts/i);
    assert.match(cluelyReceipt, /cause-to-reaction chain before the product appears/i);
    assert.match(cluelyReceipt, /turns 10-11 show Stewie using the surfaced context/i);
    assert.match(cluelyReceipt, /Do not write a postmortem about yesterday's interview/i);
    assert.ok(!cluelyReceipt.includes("product feed"));
    const cluelyNone = buildExclusiveTopicAssignmentBrief({
      companyId: "cluely",
      referenceId: "G09",
      topic: topicFixture({ topicId: "cluely-none", grade: "text_only" }),
      integrationStyle: "none",
    });
    assert.ok(cluelyNone.includes("CLUELY TOPIC SCENE OVERRIDE"));
    assert.match(cluelyNone, /may discuss the documented event directly/i);
    assert.match(cluelyNone, /do not invent an interview, meeting, or call/i);
  });
});

describe("topic-card receipt pass-through", () => {
  it("lets the claims gate keep a receipted literal line while the default stays fail-closed", () => {
    const literalLine = "Peter: The report says the pass rate dropped 14 percent last month.";
    assert.equal(
      classifyExclusiveVisualExpectation({
        companyId: "cluely",
        text: literalLine,
        approvedCtaTokens: ["CALL"],
      }),
      "literal_source",
    );
    const script = [
      "Stewie: My chart summary fell apart on the call again.",
      literalLine,
      "Stewie: That is where Cluely keeps relevant live context organized while I answer.",
      "Peter: Comment CALL and I'll send you the best way to hop on.",
    ].join("\n");
    const brandPattern = /\b(Cluely)\b/i;
    const receiptIssue =
      "source-free inventory contains an external fact, measured claim, or named source that requires a receipt";
    const strict = validateSourceFreeInventoryClaims("cluely", script, brandPattern, ["CALL"]);
    assert.ok(strict.includes(receiptIssue));
    const receipted = validateSourceFreeInventoryClaims(
      "cluely",
      script,
      brandPattern,
      ["CALL"],
      { allowReceiptedLiteralSource: true },
    );
    assert.ok(!receipted.includes(receiptIssue));
    // Only the receipt issue is waived; every other issue is unchanged.
    assert.deepEqual(receipted, strict.filter((issue) => issue !== receiptIssue));
  });

  it("adds the four-hook rubric and FACTS blocks only for topic-bound indexes", () => {
    const scripts = ["Stewie: One.\nPeter: Two.", "Stewie: Three.\nPeter: Four."];
    const prompt = inventoryDialogueReviewPrompt("cluely", scripts, {
      topicBound: [{ index: 1, factClaims: ["Filing count reached 3 on Tuesday"] }],
    });
    assert.ok(prompt.includes("TOPIC-BOUND FOUR-HOOK RUBRIC"));
    assert.ok(prompt.includes("ONLY to script index 1"));
    assert.ok(prompt.includes("[SCRIPT 1 FACTS]"));
    assert.ok(prompt.includes("- Filing count reached 3 on Tuesday"));
    assert.ok(prompt.includes("(a) CURIOSITY:"));
    assert.ok(prompt.includes("(e) FACTS ONLY:"));
    assert.match(prompt, /participant attribute, motive, behavior, customer\/data claim/i);
    assert.ok(prompt.includes("(h) FACT PRECISION:"));
    assert.match(prompt, /ANY insult, accusation, hostile analogy, mocking epithet/i);
    assert.match(prompt, /Resolve pronouns and consecutive-turn references/i);
    assert.match(prompt, /Named parties belong only in neutral literal FACTS clauses/i);
    assert.ok(prompt.includes("TOPIC-BOUND AUTHORITY OVERRIDE"));
    assert.match(prompt, /CLUELY LIVE FIT — script index 1/i);
    assert.match(prompt, /Line 1 must plainly say the other person just asked about that event/i);
    assert.match(prompt, /an implied live question fails/i);
    assert.match(prompt, /do not demand crude wording in both lines/i);
    assert.match(prompt, /directly roast words or reasoning actually present in line 1/i);
    assert.match(prompt, /never at the real people in the report/i);
    assert.match(prompt, /invented favor, payment, invitation term, venue, motive, relationship, or conduct/i);
    assert.match(prompt, /explicitly character-owned opinion or interpretation/i);
    assert.match(prompt, /FAIL any digit, spelled-out count, ordinal, or personal scene count/i);
    assert.match(prompt, /live-fit rule OVERRIDES rubric \(a\)/i);
    assert.match(prompt, /do NOT fail that pair merely because line 1 lacks a separate number or standalone paradox/i);
    assert.match(prompt, /cause-to-reaction mechanism must be concrete by line 8/i);
    assert.match(prompt, /do not demand another product capability/i);
    assert.ok(prompt.includes("exact 1,200 when FACTS says nearly 1,200"));
    // Out-of-range indexes are dropped, restoring the byte-identical prompt.
    assert.equal(
      inventoryDialogueReviewPrompt("cluely", scripts, {
        topicBound: [{ index: 9, factClaims: ["x"] }],
      }),
      inventoryDialogueReviewPrompt("cluely", scripts),
    );
    const zeroAd = inventoryDialogueReviewPrompt("cluely", scripts, {
      topicBound: [{ index: 0, factClaims: ["Filing count reached 3 on Tuesday"] }],
      contentOnlyIndexes: [0],
    });
    assert.ok(zeroAd.includes("ZERO-AD REVIEW OVERRIDE"));
    assert.ok(zeroAd.includes("script index 0 intentionally"));
    assert.match(zeroAd, /CLUELY ZERO-AD EDITORIAL OVERRIDE — script index 0/i);
    assert.match(zeroAd, /does NOT prohibit neutral mention of real companies, products, or platforms explicitly present.*FACTS/i);
    assert.match(zeroAd, /direct Peter\/Stewie discussion of the documented event is valid/i);
    assert.match(zeroAd, /first two turns are the 0-2s hook as a pair/i);
    assert.match(zeroAd, /do not require line 1 alone to contain a number or paradox/i);
    assert.match(zeroAd, /never demand a fabricated number or stronger claim/i);
    assert.match(zeroAd, /ALLOW clearly fictional counterfactuals explicitly owned by I, you, Peter, or Stewie/i);
    assert.match(zeroAd, /I'd, imagine if, or if Peter tried/i);
    assert.match(zeroAd, /FAIL it when phrased as something the documented event already caused, exposed, outlawed, punished, or changed/i);
    assert.match(zeroAd, /aims to make easier to identify does not authorize must be labeled, illegal, flagged, violation, enforcement, fines, prevention, or guaranteed identification/i);
    assert.match(zeroAd, /FAIL any invented behavior or outcome generalized to people, users, companies, platforms, regulators, bad actors, the internet, the industry/i);
    assert.doesNotMatch(zeroAd, /CLUELY LIVE FIT — script index 0/i);
    const dapitalNoNumber = inventoryDialogueReviewPrompt("dapital", scripts, {
      topicBound: [{
        index: 0,
        factClaims: ["A draft rule proposes routing offshore crypto through an authorized provider"],
      }],
      contentOnlyIndexes: [0],
    });
    assert.match(dapitalNoNumber, /DAPITAL TOPIC INFORMATION OVERRIDE — script index 0/i);
    assert.match(dapitalNoNumber, /OVERRIDES rubric \(a\)/i);
    assert.match(dapitalNoNumber, /first two turns are the 0-2s hook as a pair/i);
    assert.match(dapitalNoNumber, /do not require line 1 alone to contain a number or standalone paradox/i);
    assert.match(dapitalNoNumber, /never demand a fabricated number, leak, ban, consequence, or stronger rule/i);
    assert.match(dapitalNoNumber, /turn 9 is the only literal mechanism explanation/i);
    assert.match(dapitalNoNumber, /turn 12 is the two-sided editorial question/i);
    assert.match(dapitalNoNumber, /generic crypto jokes still fail/i);
    const dapitalNumericAd = inventoryDialogueReviewPrompt("dapital", scripts, {
      topicBound: [{ index: 1, factClaims: ["Bitcoin rose toward $64,000"] }],
    });
    assert.match(dapitalNumericAd, /Line 1 must use the exact supported number or a FACTS-bound mechanism paradox/i);
    assert.match(dapitalNumericAd, /turn 8 is the only literal mechanism explanation/i);
    assert.match(dapitalNumericAd, /turn 9 is the fixed canonical Dapital bridge/i);
    assert.match(dapitalNumericAd, /turn 12 is the fixed canonical CTA/i);
    assert.match(dapitalNumericAd, /mismatch between the documented event and Peter's mistaken interpretation is itself sufficient pre-brand comparison tension/i);
    assert.match(dapitalNumericAd, /do not require or invent a separate source artifact, post chain, or external harm/i);
    assert.match(dapitalNumericAd, /helpful transparency or bureaucratic overkill/i);
    assert.match(dapitalNumericAd, /without asserting a new concrete act, motive, effect, or participant position/i);
    assert.match(dapitalNumericAd, /fixed canonical CTA phrase 'best way to hop on' means the approved Dapital onboarding\/download resource/i);
    assert.match(dapitalNumericAd, /Never reinterpret that fixed line as a trade, investment instruction, or promise/i);
  });

  it("keeps receipted company names while preserving the default source-free ban", () => {
    const script = [
      "Stewie: OpenAI published a report saying usage changed by 14 percent.",
      "Peter: The measured change needs the original report beside the claim.",
      "Stewie: Cluely keeps the live context organized while I answer.",
      "Peter: Comment CALL and I'll send you the best way to hop on.",
    ].join("\n");
    const strict = validateSourceFreeInventoryClaims("cluely", script, /\b(Cluely)\b/i, ["CALL"]);
    assert.ok(strict.some((issue) => /third-party brand|named company/.test(issue)));
    const receipted = validateSourceFreeInventoryClaims(
      "cluely",
      script,
      /\b(Cluely)\b/i,
      ["CALL"],
      { allowReceiptedLiteralSource: true },
    );
    assert.ok(!receipted.some((issue) => /third-party brand|named company/.test(issue)));

    const attackingJoke = script.replace(
      "Peter: The measured change needs the original report beside the claim.",
      "Peter: OpenAI is stupid, but the measured change still needs the original report.",
    );
    const scoped = validateSourceFreeInventoryClaims(
      "cluely",
      attackingJoke,
      /\b(Cluely)\b/i,
      ["CALL"],
      { allowReceiptedLiteralSource: true },
    );
    assert.ok(scoped.some((issue) => /attacks or insults a named third party/.test(issue)));
  });

  it("rejects numbers invented after distillation", () => {
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: The filing count reached 3 on Tuesday.",
        ["The filing count reached 3 on Tuesday"],
      ),
      [],
    );
    assert.match(
      validateTopicBoundScriptFacts(
        "Stewie: The filing count reached 30 on Tuesday.",
        ["The filing count reached 3 on Tuesday"],
      )[0] ?? "",
      /absent from its FACTS receipts: 30/,
    );
  });

  it("rejects a completed-decoupling claim when FACTS only say step toward", () => {
    const facts = [
      "AWS allows Superblocks in customer private clouds. SOURCE EXCERPT: It's another step toward decoupling apps from models.",
    ];
    assert.match(
      validateTopicBoundScriptFacts(
        "Stewie: The point is apps stop being married to one model.",
        facts,
      )[0] ?? "",
      /overstates.*step toward decoupling.*completed app\/model separation/i,
    );
    assert.deepEqual(
      validateTopicBoundScriptFacts(
        "Stewie: This is another step toward decoupling apps from models.",
        facts,
      ),
      [],
    );
  });

  it("makes integration_style none a real zero-ad twelve-turn contract", () => {
    const noAdScript = [
      "Stewie: The interview rumor hit before breakfast and everyone panicked.",
      "Peter: Panic is not evidence, you caffeinated little disaster.",
      "Stewie: The headline made the hiring freeze sound permanent.",
      "Peter: A headline compresses timing, scope, and exceptions into one scream.",
      "Stewie: So the scary part was missing the mechanism underneath it.",
      "Peter: Exactly, temporary budget approval can look like a permanent freeze.",
      "Stewie: Recruiters pause openings while teams wait for the next allocation.",
      "Peter: That delay hurts, but it is different from deleting every role.",
      "Stewie: My group chat skipped that distinction and declared civilization over.",
      "Peter: Your group chat treats every calendar invite like a meteor.",
      "Stewie: I would save the mechanism before forwarding the panic next time.",
      "Peter: Which side are you on, frozen forever or waiting on budget?",
    ].join("\n");
    assert.deepEqual(
      validateStrictSourceFreeWriterSlots("cluely", noAdScript, ["CALL"], { contentOnly: true }),
      [],
    );
    assert.deepEqual(
      validateStrictSourceFreeCanonicalCopy("cluely", noAdScript, ["CALL"], true, { contentOnly: true }),
      [],
    );
    const schema = strictCompanyScriptsAnthropicSchema(2, {
      companyId: "cluely",
      allowedCtas: ["CALL"],
      contentOnlyIndexes: [1],
    }) as {
      properties: { scripts: { properties: Record<string, { $ref: string }> } };
    };
    assert.equal(schema.properties.scripts.properties.script_01.$ref, "#/$defs/strictScript");
    assert.equal(schema.properties.scripts.properties.script_02.$ref, "#/$defs/strictContentOnlyScript");
    const schemaRecord = schema as unknown as {
      $defs: Record<string, { properties: { text: { description: string } } }>;
    };
    assert.match(
      schemaRecord.$defs.contentOnlyStewieTurn.properties.text.description,
      /never mention the promoted brand or product/i,
    );
    assert.match(
      schemaRecord.$defs.contentOnlyPeterTurn.properties.text.description,
      /never include a comment, download, share, follow, send/i,
    );
  });

  it("threads topic review options through reviewSourceFreeInventoryDialogue", async () => {
    const captured: string[] = [];
    const fakeStructuredOutput = async (options: { prompt: string }) => {
      captured.push(options.prompt);
      return { reviews: [{ index: 0, pass: true, issues: [] }] };
    };
    const reviews = await reviewSourceFreeInventoryDialogue(
      "cluely",
      ["Stewie: One.\nPeter: Two."],
      "gpt-5.6-luna",
      fakeStructuredOutput as never,
      { topicBound: [{ index: 0, factClaims: ["Filing count reached 3 on Tuesday"] }] },
    );
    assert.equal(reviews[0].pass, true);
    assert.ok(captured[0].includes("TOPIC-BOUND FOUR-HOOK RUBRIC"));
    captured.length = 0;
    await reviewSourceFreeInventoryDialogue(
      "cluely",
      ["Stewie: One.\nPeter: Two."],
      "gpt-5.6-luna",
      fakeStructuredOutput as never,
    );
    assert.ok(!captured[0].includes("TOPIC-BOUND FOUR-HOOK RUBRIC"));
  });

  it("worker-phase stampIntegrationStyle keeps the authoring-time style", () => {
    const contract = {
      version: "golden-v1",
      companyId: "cluely",
      referenceId: "G01",
      scriptSha256: "0".repeat(64),
      approved: true,
      errors: [],
      lines: [],
      integrationStyle: "punchline",
    } as unknown as ExclusiveVisualContract;
    const provenance = {
      version: "exclusive-script-provenance-v1",
      integrationStyle: "punchline",
    } as unknown as ExclusiveScriptGenerationProvenance;
    const output: ExclusiveScriptPhaseOutput = {
      script: { number: 7, angle: "G01 — t", script: "Stewie: Hi.", variantId: "xlsx-7-g01-t" },
      contract,
      provenance,
    };
    // Env weights that would force "receipt" must not override the authored
    // "punchline" stamp.
    const stamped = stampIntegrationStyle(output, {
      companyId: "cluely",
      batchDayKey: "2026-07-31",
    }, {
      enabled: true,
      weightsEnv: { PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_CLUELY: "receipt:1" },
    });
    assert.equal(stamped, output);
    // A contract-only stamp is backfilled onto the provenance receipt.
    const partial: ExclusiveScriptPhaseOutput = {
      script: output.script,
      contract,
      provenance: {
        version: "exclusive-script-provenance-v1",
      } as unknown as ExclusiveScriptGenerationProvenance,
    };
    const backfilled = stampIntegrationStyle(partial, {
      companyId: "cluely",
      batchDayKey: "2026-07-31",
    }, { enabled: true });
    assert.equal(backfilled.provenance.integrationStyle, "punchline");
    assert.equal(backfilled.contract.integrationStyle, "punchline");
  });
});

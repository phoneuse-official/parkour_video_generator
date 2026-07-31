import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateTopicCardFile } from "../lib/topicCards/topicCardSchema";
import {
  DEFAULT_INTEGRATION_STYLE_WEIGHTS,
  DISTILL_CANDIDATE_LIMIT,
  TOPIC_HARD_FLOOR_PROMPT,
  buildDistillPrompt,
  buildTopicCardFile,
  deterministicTopicPostCheck,
  distillTopicsResponseSchema,
  nicheFitScore,
  preScoreCandidate,
  rankCandidatesForDistillation,
  validateDistillTopicsResponse,
  type DistillTopicDraft,
} from "../lib/topicCards/topicDistill";
import {
  appendTopicLedgerEntries,
  TOPIC_LEDGER_MAX_ENTRIES,
  isDuplicateTopicKey,
  topicKeyShingles,
  topicKeySimilarity,
  type TopicLedgerEntry,
} from "../lib/topicCards/topicLedger";
import type { TopicCandidate } from "../lib/topicCards/topicSources";

const NOW = new Date("2026-07-31T12:00:00.000Z");

function candidate(overrides: Partial<TopicCandidate> = {}): TopicCandidate {
  const url = overrides.url ?? "https://www.coindesk.com/markets/2026/07/30/etf-inflows/";
  return {
    companyId: "dapital",
    sourceId: "coindesk-rss",
    sourceName: "CoinDesk",
    title: "Bitcoin ETF inflows hit $1.2B in a single day",
    url,
    publishedAt: "2026-07-31T08:00:00.000Z",
    excerpt: "Bitcoin ETF inflows hit $1.2B in a single day — Spot bitcoin ETFs recorded $1.2B of net inflows.",
    magnitude: 0.8,
    facts: [
      {
        fact_id: "f-aaaaaaaaaa",
        claim: "CoinDesk reports: Bitcoin ETF inflows hit $1.2B in a single day",
        source_name: "CoinDesk",
        source_url: url,
        excerpt: "Bitcoin ETF inflows hit $1.2B in a single day — the largest since launch.",
        retrieved_at: NOW.toISOString(),
      },
    ],
    ...overrides,
  };
}

function draft(overrides: Partial<DistillTopicDraft> = {}): DistillTopicDraft {
  return {
    candidate_index: 0,
    headline: "ETFs just ate $1.2B of bitcoin in one day",
    meme_score: 0.8,
    curiosity_seed: "$1.2B of bitcoin bought in a single day — by suits, not degens",
    comedy_axis: "Peter thinks ETFs are boring boomer tech; Stewie explains the suits just outbought every degen",
    mechanism: "When ETF inflows spike, issuers must buy spot BTC the same day, which is what actually pushes price",
    closer: "Team Suits or Team Degens — who actually controls this market now?",
    niche_frame: "crypto — ETF flow mechanics",
    cited_fact_ids: ["f-aaaaaaaaaa"],
    ...overrides,
  };
}

describe("topic distill: deterministic pre-score", () => {
  it("scores fresher, bigger, on-niche candidates higher", () => {
    const fresh = candidate();
    const stale = candidate({ publishedAt: "2026-07-30T08:00:00.000Z" });
    assert.ok(preScoreCandidate("dapital", fresh, NOW) > preScoreCandidate("dapital", stale, NOW));
    const small = candidate({ magnitude: 0.1 });
    assert.ok(preScoreCandidate("dapital", fresh, NOW) > preScoreCandidate("dapital", small, NOW));
    const offNiche = candidate({
      title: "Local bakery wins award",
      excerpt: "A bakery won an award.",
    });
    assert.equal(nicheFitScore("dapital", offNiche), 0.35);
    assert.equal(nicheFitScore("dapital", candidate()), 1);
    assert.equal(nicheFitScore("cluely", { title: "AI interview tools banned", excerpt: "" }), 1);
  });

  it("applies the company half-life (dapital decays twice as fast)", () => {
    const twelveHoursOld = candidate({ publishedAt: "2026-07-31T00:00:00.000Z", title: "plain title", excerpt: "plain" });
    const dapitalScore = preScoreCandidate("dapital", twelveHoursOld, NOW);
    const cluelyScore = preScoreCandidate("cluely", { ...twelveHoursOld, companyId: "cluely" }, NOW);
    // Same niche multiplier (off-niche both) — only the half-life differs.
    assert.ok(Math.abs(dapitalScore / cluelyScore - 0.5 / Math.exp(-Math.LN2 / 2)) < 1e-9);
  });
});

describe("topic distill: ranking + ledger dedup", () => {
  it("drops candidates similar to a ledger topic used inside the 7-day window", () => {
    const ledger: TopicLedgerEntry[] = [
      {
        companyId: "dapital",
        topicKey: topicKeyShingles("Bitcoin ETF inflows hit $1.2B in a single day", "https://www.coindesk.com/markets/2026/07/30/etf-inflows/"),
        usedAt: "2026-07-29T12:00:00.000Z",
      },
    ];
    const { selected, droppedAsDuplicates } = rankCandidatesForDistillation({
      companyId: "dapital",
      candidates: [candidate(), candidate({ title: "Solana -12.5% while funding flips", url: "https://www.coingecko.com/en/coins/solana" })],
      ledger,
      now: NOW,
    });
    assert.equal(droppedAsDuplicates, 1);
    assert.equal(selected.length, 1);
    assert.match(selected[0].candidate.title, /Solana/);
  });

  it("ignores ledger entries outside the window or from the other company", () => {
    const key = topicKeyShingles("Bitcoin ETF inflows hit $1.2B in a single day", "https://www.coindesk.com/markets/2026/07/30/etf-inflows/");
    const stale: TopicLedgerEntry = { companyId: "dapital", topicKey: key, usedAt: "2026-07-20T12:00:00.000Z" };
    const otherCompany: TopicLedgerEntry = { companyId: "cluely", topicKey: key, usedAt: "2026-07-30T12:00:00.000Z" };
    assert.equal(isDuplicateTopicKey(key, [stale], "dapital", NOW), false);
    assert.equal(isDuplicateTopicKey(key, [otherCompany], "dapital", NOW), false);
    assert.equal(isDuplicateTopicKey(key, [{ ...stale, usedAt: "2026-07-28T12:00:00.000Z" }], "dapital", NOW), true);
  });

  it("caps the prompt at the candidate limit, highest pre-score first", () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      candidate({
        title: `Bitcoin mover story number ${index}`,
        url: `https://www.coindesk.com/story-${index}`,
        magnitude: (index + 1) / 20,
      }),
    );
    const { selected } = rankCandidatesForDistillation({ companyId: "dapital", candidates: many, ledger: [], now: NOW });
    assert.equal(selected.length, DISTILL_CANDIDATE_LIMIT);
    assert.ok(selected[0].preScore >= selected[selected.length - 1].preScore);
    assert.match(selected[0].candidate.title, /number 19/);
  });

  it("a rewritten headline for the same article still collides via URL shingles", () => {
    const a = topicKeyShingles("Bitcoin ETF inflows hit $1.2B in a single day", "https://www.coindesk.com/markets/2026/07/30/etf-inflows/");
    const b = topicKeyShingles("Wall Street's ETF machine swallowed a record chunk of BTC", "https://www.coindesk.com/markets/2026/07/30/etf-inflows/");
    assert.ok(topicKeySimilarity(a, b) > 0, "URL tokens must contribute overlap");
    assert.ok(topicKeySimilarity(a, a) === 1);
  });
});

describe("topic distill: ledger append", () => {
  it("is idempotent per company/key/day and stays bounded", () => {
    const entry: TopicLedgerEntry = {
      companyId: "dapital",
      topicKey: ["a b c"],
      usedAt: "2026-07-31T05:00:00.000Z",
    };
    const once = appendTopicLedgerEntries([], [entry]);
    const twice = appendTopicLedgerEntries(once, [{ ...entry, usedAt: "2026-07-31T09:00:00.000Z" }]);
    assert.equal(twice.length, 1);
    const nextDay = appendTopicLedgerEntries(twice, [{ ...entry, usedAt: "2026-08-01T05:00:00.000Z" }]);
    assert.equal(nextDay.length, 2);
    const flood = Array.from({ length: TOPIC_LEDGER_MAX_ENTRIES + 40 }, (_, index) => ({
      companyId: "dapital" as const,
      topicKey: [`key ${index}`],
      usedAt: "2026-07-31T05:00:00.000Z",
    }));
    const bounded = appendTopicLedgerEntries([], flood);
    assert.equal(bounded.length, TOPIC_LEDGER_MAX_ENTRIES);
    assert.deepEqual(bounded[bounded.length - 1].topicKey, [`key ${TOPIC_LEDGER_MAX_ENTRIES + 39}`]);
  });
});

describe("topic distill: prompt + schema", () => {
  it("embeds the hard floor verbatim and every candidate's receipts", () => {
    const { selected } = rankCandidatesForDistillation({ companyId: "dapital", candidates: [candidate()], ledger: [], now: NOW });
    const prompt = buildDistillPrompt({ companyId: "dapital", selected });
    assert.ok(prompt.includes(TOPIC_HARD_FLOOR_PROMPT));
    assert.ok(prompt.includes("fact_id: f-aaaaaaaaaa"));
    assert.ok(prompt.includes("crypto"));
    const cluelyPrompt = buildDistillPrompt({ companyId: "cluely", selected });
    assert.match(cluelyPrompt, /interviews, jobs, or AI tools/);
  });

  it("builds a strict structured-output schema", () => {
    const schema = distillTopicsResponseSchema(5) as { properties: { topics: { items: { properties: Record<string, unknown>; required: string[] }; maxItems: number } } };
    assert.equal(schema.properties.topics.maxItems, 6);
    assert.deepEqual(
      [...schema.properties.topics.items.required].sort(),
      ["candidate_index", "cited_fact_ids", "closer", "comedy_axis", "curiosity_seed", "headline", "mechanism", "meme_score", "niche_frame"].sort(),
    );
    assert.equal((schema.properties.topics.items.properties.candidate_index as { maximum: number }).maximum, 4);
  });
});

describe("topic distill: response validation", () => {
  const valid = { topics: [draft()] };

  it("accepts a well-formed response", () => {
    const drafts = validateDistillTopicsResponse(valid, 3);
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].candidate_index, 0);
  });

  it("rejects out-of-range and duplicate candidate indexes", () => {
    assert.throws(() => validateDistillTopicsResponse({ topics: [draft({ candidate_index: 3 })] }, 3), /candidate_index/);
    assert.throws(() => validateDistillTopicsResponse({ topics: [draft(), draft()] }, 3), /reuses candidate_index/);
  });

  it("rejects missing fields, bad meme_score, and empty citations", () => {
    assert.throws(() => validateDistillTopicsResponse({ topics: [draft({ mechanism: "  " })] }, 3), /mechanism/);
    assert.throws(() => validateDistillTopicsResponse({ topics: [draft({ meme_score: 1.4 })] }, 3), /meme_score/);
    assert.throws(() => validateDistillTopicsResponse({ topics: [draft({ cited_fact_ids: [] })] }, 3), /cited_fact_ids/);
    assert.throws(() => validateDistillTopicsResponse({ topics: [draft({ cited_fact_ids: ["a", "b", "c", "d", "e", "f"] })] }, 3), /at most 5/);
    assert.throws(() => validateDistillTopicsResponse({ nope: true }, 3), /topics array/);
  });
});

describe("topic distill: deterministic post-check (fabricated-stats rail)", () => {
  it("passes when every named number appears in a cited receipt", () => {
    assert.deepEqual(deterministicTopicPostCheck(draft(), candidate()), []);
  });

  it("drops numbers that appear in no cited fact", () => {
    const violations = deterministicTopicPostCheck(
      draft({ curiosity_seed: "ETFs bought $3.7B of bitcoin yesterday" }),
      candidate(),
    );
    assert.equal(violations.length, 1);
    assert.match(violations[0], /curiosity_seed names "3\.7"/);
  });

  it("drops citations of unknown fact ids", () => {
    const violations = deterministicTopicPostCheck(draft({ cited_fact_ids: ["f-zzzzzzzzzz"] }), candidate());
    assert.ok(violations.some((violation) => violation.includes("unknown fact_ids")));
  });

  it("drops guaranteed-outcome phrasing (hard floor)", () => {
    const violations = deterministicTopicPostCheck(
      draft({ closer: "Buy now — a pump is guaranteed. Team Suits or Team Degens?" }),
      candidate(),
    );
    assert.ok(violations.some((violation) => violation.includes("guaranteed outcome")));
  });

  it("normalizes comma and trailing-zero number formats before matching", () => {
    const withFormattedNumber = candidate({
      facts: [{
        ...candidate().facts[0],
        claim: "Net inflows reached 1,200 million dollars",
        excerpt: "Net inflows reached 1,200 million dollars.",
      }],
    });
    const violations = deterministicTopicPostCheck(
      draft({ curiosity_seed: "1200 million dollars walked into bitcoin", headline: "no numbers here", closer: "Side A or side B?" }),
      withFormattedNumber,
    );
    assert.deepEqual(violations, []);
  });
});

describe("topic distill: card assembly", () => {
  it("builds a schema-valid card carrying receipts and proof grades", () => {
    const accepted = [{
      draft: draft(),
      candidate: candidate(),
      preScore: 0.7,
      topicKey: topicKeyShingles(candidate().title, candidate().url),
    }];
    const proofByFactId = new Map([[
      "f-aaaaaaaaaa",
      { receipt_grade: "screenshot" as const, proof_asset_id: "topicproof-dapital-abc123def456" },
    ]]);
    const card = buildTopicCardFile({
      companyId: "dapital",
      harvestedAt: NOW.toISOString(),
      accepted,
      proofByFactId,
      now: NOW,
    });
    assert.deepEqual(validateTopicCardFile(card), []);
    assert.equal(card.topics.length, 1);
    const [topic] = card.topics;
    assert.equal(topic.topic_id, "dapital-2026-07-31-01");
    assert.ok(topic.score >= 0 && topic.score <= 1);
    assert.deepEqual(topic.integration_style_weights, DEFAULT_INTEGRATION_STYLE_WEIGHTS);
    assert.equal(topic.facts.length, 1);
    assert.equal(topic.facts[0].receipt_grade, "screenshot");
    assert.equal(topic.facts[0].proof_asset_id, "topicproof-dapital-abc123def456");
  });

  it("degrades facts without proof to text_only and keeps only cited facts", () => {
    const twoFactCandidate = candidate({
      facts: [
        candidate().facts[0],
        { ...candidate().facts[0], fact_id: "f-bbbbbbbbbb", claim: "An uncited side fact about 42 things" },
      ],
    });
    const card = buildTopicCardFile({
      companyId: "dapital",
      harvestedAt: NOW.toISOString(),
      accepted: [{ draft: draft(), candidate: twoFactCandidate, preScore: 0.5, topicKey: ["k"] }],
      now: NOW,
    });
    assert.deepEqual(validateTopicCardFile(card), []);
    assert.equal(card.topics[0].facts.length, 1, "uncited facts must not ship on the card");
    assert.equal(card.topics[0].facts[0].receipt_grade, "text_only");
    assert.equal(card.topics[0].facts[0].proof_asset_id, undefined);
  });

  it("rejects malformed cards via the schema validator (invalid card == no card)", () => {
    assert.notDeepEqual(validateTopicCardFile({ schema: 2, companyId: "dapital", harvestedAt: NOW.toISOString(), topics: [] }), []);
    assert.notDeepEqual(validateTopicCardFile({ schema: 1, companyId: "acme", harvestedAt: NOW.toISOString(), topics: [] }), []);
    const good = buildTopicCardFile({
      companyId: "cluely",
      harvestedAt: NOW.toISOString(),
      accepted: [{ draft: draft(), candidate: candidate({ companyId: "cluely" }), preScore: 0.5, topicKey: ["k"] }],
      now: NOW,
    });
    const broken = JSON.parse(JSON.stringify(good)) as { topics: Array<{ facts: Array<Record<string, unknown>> }> };
    broken.topics[0].facts[0].excerpt = "";
    assert.notDeepEqual(validateTopicCardFile(broken), []);
    const paraphrased = JSON.parse(JSON.stringify(good)) as { topics: Array<{ facts: Array<Record<string, unknown>> }> };
    paraphrased.topics[0].facts[0].excerpt = "x".repeat(300);
    assert.notDeepEqual(validateTopicCardFile(paraphrased), [], "over-limit excerpts cannot be receipts");
  });
});

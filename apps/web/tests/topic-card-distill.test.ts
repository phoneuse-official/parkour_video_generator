import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateTopicCardFile } from "../lib/topicCards/topicCardSchema";
import {
  DEFAULT_INTEGRATION_STYLE_WEIGHTS,
  CLUELY_AI_TECH_EDITORIAL_WEIGHTS,
  DEFAULT_TOPIC_LLM_TIMEOUT_MS,
  DISTILL_CANDIDATE_LIMIT,
  TOPIC_HARD_FLOOR_PROMPT,
  buildDistillPrompt,
  buildTopicCardFile,
  buildTopicFidelityReviewPrompt,
  deterministicTopicPostCheck,
  distillTopicsResponseSchema,
  nicheFitScore,
  preScoreCandidate,
  rankCandidatesForDistillation,
  topicFidelityReviewResponseSchema,
  topicLlmTimeoutMs,
  validateDistillTopicsResponse,
  validateTopicFidelityReviewResponse,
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

describe("topic-card LLM timeout", () => {
  it("gives frontier models bounded production headroom", () => {
    assert.equal(topicLlmTimeoutMs(undefined), DEFAULT_TOPIC_LLM_TIMEOUT_MS);
    assert.equal(topicLlmTimeoutMs("120000"), 120_000);
    assert.equal(topicLlmTimeoutMs("1000"), 30_000);
    assert.equal(topicLlmTimeoutMs("999999"), 180_000);
    assert.equal(topicLlmTimeoutMs("not-a-number"), DEFAULT_TOPIC_LLM_TIMEOUT_MS);
  });
});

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
    assert.match(prompt, /direct side-taking QUESTION/i);
    assert.match(prompt, /clearly subjective viewer labels/i);
    assert.match(prompt, /may not assert a new concrete effect, actor, mechanism, or outcome/i);
    assert.match(prompt, /question mark does not make an invented factual premise safe/i);
    assert.match(prompt, /report only a provocative quote or outcome.*SKIP that candidate/i);
    assert.match(prompt, /Never instruct the audience to comment, pick, drop, share, follow, download, send/i);
    assert.match(prompt, /Choose 4-6 topics.*Evaluate every candidate/i);
    const cluelyPrompt = buildDistillPrompt({ companyId: "cluely", selected });
    assert.match(cluelyPrompt, /NEVER manufacture a hiring, interview, job-security, or career consequence/);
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

describe("topic distill: semantic fidelity review", () => {
  const accepted = [{
    draft: draft(),
    candidate: candidate(),
    preScore: 0.7,
    topicKey: ["bitcoin etf"],
  }];

  it("provides every draft field and exact receipt while forbidding topical leaps", () => {
    const prompt = buildTopicFidelityReviewPrompt({ companyId: "cluely", accepted });
    assert.match(prompt, /an AI story does not automatically imply hiring, interviews, job security, or career credibility/);
    assert.match(prompt, /5\.3 million people use it.*does NOT support.*5\.3 million agree/);
    assert.match(prompt, /A provocative quote is not an explanation/i);
    assert.match(prompt, /A goal is not a mechanism/i);
    assert.match(prompt, /transparency obligations aim to make chatbots easier to identify.*is not enough/i);
    assert.match(prompt, /does NOT support adding data control, privacy, competitors, customers, motives, hypocrisy/i);
    assert.match(prompt, /A question mark does not launder a fabricated factual premise/i);
    assert.match(prompt, /helpful transparency or bureaucratic overkill/i);
    assert.match(prompt, /FAIL only when a side asserts a new concrete effect, actor, mechanism, outcome/i);
    assert.match(prompt, /control-versus-sharing, capitalist-versus-commune, or trust-versus-openness/i);
    assert.match(prompt, /fictional misunderstanding, prank, analogy, or opinion/i);
    assert.match(prompt, /Resolve pronouns and epithets back to named participants/i);
    assert.match(prompt, /ai-career niche_frame itself fails unless a cited receipt explicitly mentions jobs/);
    assert.match(prompt, /Another step toward decoupling.*does NOT support.*separates/i);
    assert.match(prompt, /generic closer copied from another story/i);
    assert.match(prompt, /Bitcoin ETF inflows hit \$1\.2B in a single day/);
    assert.match(prompt, /verbatim excerpt:/);
    const schema = topicFidelityReviewResponseSchema(2) as {
      properties: { reviews: { minItems: number; maxItems: number; items: { properties: { draft_position: { maximum: number } } } } };
    };
    assert.equal(schema.properties.reviews.minItems, 2);
    assert.equal(schema.properties.reviews.maxItems, 2);
    assert.equal(schema.properties.reviews.items.properties.draft_position.maximum, 1);
  });

  it("requires exact coverage and consistent pass/issues semantics", () => {
    assert.deepEqual(
      validateTopicFidelityReviewResponse({ reviews: [{ draft_position: 0, pass: true, issues: [] }] }, 1),
      [{ draft_position: 0, pass: true, issues: [] }],
    );
    assert.throws(
      () => validateTopicFidelityReviewResponse({ reviews: [{ draft_position: 0, pass: true, issues: [] }] }, 2),
      /exactly 2 reviews/,
    );
    assert.throws(
      () => validateTopicFidelityReviewResponse({ reviews: [
        { draft_position: 0, pass: true, issues: [] },
        { draft_position: 0, pass: false, issues: ["unsupported hiring implication"] },
      ] }, 2),
      /uniquely cover/,
    );
    assert.throws(
      () => validateTopicFidelityReviewResponse({ reviews: [{ draft_position: 0, pass: false, issues: [] }] }, 1),
      /fails without an issue/,
    );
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

  it("drops clickbait superlatives absent from the cited receipt", () => {
    const violations = deterministicTopicPostCheck(
      draft({ mechanism: "The company posted record profit before the CEO made the claim" }),
      candidate(),
    );
    assert.ok(violations.some((violation) => /unsupported factual qualifier "record"/.test(violation)));
    const supported = candidate({
      facts: [{ ...candidate().facts[0], excerpt: "The company reported record inflows of $1.2B." }],
    });
    assert.deepEqual(
      deterministicTopicPostCheck(
        draft({ mechanism: "The company reported record inflows of $1.2B" }),
        supported,
      ),
      [],
    );
  });

  it("drops interrogative premises and unsupported plural-actor generalizations", () => {
    const questionCandidate = candidate({
      title: "Can Reddit fend off AI spam?",
      facts: [{
        ...candidate().facts[0],
        claim: "The Verge asks: Can Reddit fend off AI spam?",
        excerpt: "Can Reddit fend off AI spam? — A user asked a skincare question and received dozens of responses.",
      }],
    });
    assert.ok(deterministicTopicPostCheck(
      draft({ mechanism: "AI spam floods Reddit communities" }),
      questionCandidate,
    ).some((violation) => /interrogative/.test(violation)));
    assert.ok(deterministicTopicPostCheck(
      draft({ mechanism: "AI industry leaders question frontier labs" }),
      candidate({
        facts: [{ ...candidate().facts[0], excerpt: "Palantir CEO Alex Karp questioned frontier labs." }],
      }),
    ).some((violation) => /unsupported plural actors "leaders"/.test(violation)));
  });

  it("preserves an unfinished step-toward qualifier instead of claiming completed separation", () => {
    const awsCandidate = candidate({
      companyId: "cluely",
      title: "AWS embeds Superblocks in customer private clouds",
      facts: [{
        ...candidate().facts[0],
        claim: "AWS allows Superblocks to be embedded into customer private clouds",
        excerpt: "AWS now allows vibe-coding tool Superblocks to be embedded into the private clouds of AWS customers. It's another step toward decoupling apps from models.",
      }],
    });
    const overstated = deterministicTopicPostCheck(
      draft({
        headline: "AWS made vibe-coding apps less tied to one model",
        curiosity_seed: "Superblocks can now run inside AWS customer private clouds",
        mechanism: "Embedding Superblocks separates the app layer from the underlying model",
        closer: "Private-cloud flexibility or deployment complexity?",
        niche_frame: "ai-tech deployment architecture",
      }),
      awsCandidate,
    );
    assert.ok(overstated.some((violation) => /drops the receipt progress qualifier/.test(violation)));
    assert.ok(overstated.some((violation) => /headline overstates.*completed decoupling/.test(violation)));

    assert.deepEqual(
      deterministicTopicPostCheck(
        draft({
          headline: "AWS embeds Superblocks in customer private clouds",
          curiosity_seed: "Superblocks can now run inside AWS customer private clouds",
          mechanism: "Embedding Superblocks is another step toward decoupling apps from models",
          closer: "Private-cloud flexibility or deployment complexity?",
          niche_frame: "ai-tech deployment architecture",
        }),
        awsCandidate,
      ),
      [],
    );
  });

  it("drops a closer copied from an unrelated story", () => {
    const awsCandidate = candidate({
      companyId: "cluely",
      title: "AWS embeds Superblocks in customer private clouds",
      facts: [{
        ...candidate().facts[0],
        claim: "AWS allows Superblocks to be embedded into customer private clouds",
        excerpt: "AWS allows Superblocks to be embedded into customer private clouds as another step toward decoupling apps from models.",
      }],
    });
    const violations = deterministicTopicPostCheck(
      draft({
        headline: "AWS lets Superblocks embed inside private clouds",
        curiosity_seed: "another step toward decoupling apps from models",
        comedy_axis: "Peter mistakes cloud embedding for putting an app in the sky",
        mechanism: "Embedding Superblocks is another step toward decoupling apps from models",
        closer: "Helpful transparency or bureaucratic overkill?",
        niche_frame: "ai-tech private-cloud deployment",
      }),
      awsCandidate,
    );
    assert.ok(violations.some((violation) => /no substantive concept/.test(violation)));
  });

  it("drops an out-of-context opener that omits every headline entity", () => {
    const awsCandidate = candidate({
      companyId: "cluely",
      title: "AWS helps Superblocks move into private clouds",
      facts: [{
        ...candidate().facts[0],
        claim: "AWS allows Superblocks in customer private clouds",
        excerpt: "AWS allows Superblocks to be embedded in customer private clouds.",
      }],
    });
    const violations = deterministicTopicPostCheck(
      draft({ curiosity_seed: "Another step toward decoupling apps from models" }),
      awsCandidate,
    );
    assert.ok(violations.some((violation) => /omits every primary source-headline entity: AWS, Superblocks/.test(violation)));
  });

  it("drops a mechanism too long to serve as the deterministic dialogue anchor", () => {
    const violations = deterministicTopicPostCheck(
      draft({ mechanism: "This deliberately overlong mechanism keeps adding unnecessary words until it exceeds the exact spoken line budget that the content-only dialogue authority can safely preserve without truncation or paraphrase" }),
      candidate(),
    );
    assert.ok(violations.some((violation) => /24-spoken-word authority anchor/.test(violation)));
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
      draft({ curiosity_seed: "1200 million dollars walked into bitcoin", headline: "no numbers here", closer: "Bitcoin suits or bitcoin degens?" }),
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

  it("keeps general Cluely ai-tech news editorial instead of forcing a product scene", () => {
    const card = buildTopicCardFile({
      companyId: "cluely",
      harvestedAt: NOW.toISOString(),
      accepted: [{
        draft: draft({ niche_frame: "ai-tech — cloud app-model separation" }),
        candidate: candidate({ companyId: "cluely" }),
        preScore: 0.5,
        topicKey: ["cloud"],
      }],
      now: NOW,
    });
    assert.deepEqual(card.topics[0].integration_style_weights, CLUELY_AI_TECH_EDITORIAL_WEIGHTS);
    const careerCard = buildTopicCardFile({
      companyId: "cluely",
      harvestedAt: NOW.toISOString(),
      accepted: [{
        draft: draft({ niche_frame: "ai-career — interview workflow" }),
        candidate: candidate({ companyId: "cluely" }),
        preScore: 0.5,
        topicKey: ["career"],
      }],
      now: NOW,
    });
    assert.deepEqual(careerCard.topics[0].integration_style_weights, DEFAULT_INTEGRATION_STYLE_WEIGHTS);
  });

  it("rejects malformed cards via the schema validator (invalid card == no card)", () => {
    assert.notDeepEqual(validateTopicCardFile({ schema: 1, companyId: "dapital", harvestedAt: NOW.toISOString(), topics: [] }), []);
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

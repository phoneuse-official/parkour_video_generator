import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  joinHitsToLibrary,
  readBrollIndexMap,
  searchBrollLibrary,
  writeBrollIndexMap,
  type BrollIndexMap,
} from "../lib/twelveLabsBrollSearch";

function sampleMap(): BrollIndexMap {
  return {
    indexId: "idx_123",
    videos: [
      {
        videoId: "vid-a",
        clipId: "clip-market-heatmap",
        absolutePath: "/library/clips/market-heatmap.mp4",
        sizeBytes: 1000,
        durationSec: 12,
        slotTypes: ["proof_source", "concept_visual"],
        semanticTags: ["market_context", "stock_chart"],
        indexedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        videoId: "vid-b",
        clipId: "clip-trading-stress-meme",
        absolutePath: "/library/clips/trading-stress.mp4",
        sizeBytes: 2000,
        durationSec: 6,
        slotTypes: ["reaction_meme"],
        semanticTags: ["trading_stress"],
        indexedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
  };
}

describe("broll index map", () => {
  const mapFileKey = "TWELVELABS_BROLL_MAP_FILE";
  afterEach(() => {
    delete process.env[mapFileKey];
  });

  it("round-trips the mapping file atomically", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-map-"));
    process.env[mapFileKey] = path.join(dir, "map.json");
    assert.equal(await readBrollIndexMap(), null);
    await writeBrollIndexMap(sampleMap());
    const roundTripped = await readBrollIndexMap();
    assert.equal(roundTripped?.indexId, "idx_123");
    assert.equal(roundTripped?.videos.length, 2);
  });
});

describe("hit joining", () => {
  it("joins hits to library entries and derives relevance", () => {
    const joined = joinHitsToLibrary(
      [
        { videoId: "vid-b", startSec: 1.5, endSec: 5.5, score: 84 },
        { videoId: "vid-a", startSec: 0, endSec: 8 },
        { videoId: "vid-unknown", startSec: 0, endSec: 4 },
      ],
      sampleMap(),
    );
    assert.equal(joined.length, 2, "unknown video ids must be dropped");
    assert.equal(joined[0].clipId, "clip-trading-stress-meme");
    assert.equal(joined[0].relevance, 0.98);
    assert.equal(joined[1].clipId, "clip-market-heatmap");
    assert.ok(
      joined[1].relevance < joined[0].relevance,
      "relevance must decay monotonically with result position",
    );
    assert.deepEqual(joined[0].slotTypes, ["reaction_meme"]);
  });
});

describe("library search", () => {
  const mapFileKey = "TWELVELABS_BROLL_MAP_FILE";
  const indexIdKey = "TWELVELABS_BROLL_INDEX_ID";
  afterEach(() => {
    delete process.env[mapFileKey];
    delete process.env[indexIdKey];
  });

  it("is inert in a test runtime without injected deps", async () => {
    assert.deepEqual(await searchBrollLibrary({ query: "market heatmap" }), []);
  });

  it("returns [] for empty queries and missing mapping", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-search-"));
    process.env[mapFileKey] = path.join(dir, "missing.json");
    assert.deepEqual(await searchBrollLibrary({ query: "  " }), []);
    assert.deepEqual(
      await searchBrollLibrary({ query: "anything", deps: { search: async () => [] } }),
      [],
    );
  });

  it("searches via injected deps and joins against the mapping", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-search-ok-"));
    process.env[mapFileKey] = path.join(dir, "map.json");
    // Pin the env override (design: explicit env beats the map's indexId) so
    // a developer's real .env.local index id cannot leak into the assertion.
    process.env[indexIdKey] = "idx_123";
    await writeBrollIndexMap(sampleMap());
    const calls: Array<{ indexId: string; queryText: string }> = [];
    const hits = await searchBrollLibrary({
      query: "trader panic reaction",
      limit: 3,
      deps: {
        search: async (params) => {
          calls.push({ indexId: params.indexId, queryText: params.queryText });
          return [
            { videoId: "vid-b", startSec: 2, endSec: 6, score: 90 },
            { videoId: "vid-a", startSec: 10, endSec: 14, score: 60 },
          ];
        },
      },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].indexId, "idx_123");
    assert.equal(hits.length, 2);
    assert.equal(hits[0].clipId, "clip-trading-stress-meme");
  });

  it("swallows search failures and falls back to []", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-search-fail-"));
    process.env[mapFileKey] = path.join(dir, "map.json");
    await writeBrollIndexMap(sampleMap());
    const hits = await searchBrollLibrary({
      query: "anything",
      deps: {
        search: async () => {
          throw new Error("api down");
        },
      },
    });
    assert.deepEqual(hits, []);
  });
});

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { DiscoveryConfig } from "../lib/discovery/types";

const baseConfig: DiscoveryConfig = {
  freshnessHours: 48,
  scanCadenceMinutes: 120,
  manualRefreshEnabled: true,
  providerTimeoutMs: 1,
  maxCandidatesPerScan: 10,
  maxLlmScoresPerScan: 0,
  maxLlmScoresPerDay: 0,
  minCompositeScore: 50,
  weights: {
    engagementVelocity: 0.3,
    hookQuality: 0.3,
    bridgeable: 0.25,
    topicFit: 0.15,
  },
  reddit: {
    mode: "official-json",
    sorts: [],
    limitPerSubredditSort: 0,
    subreddits: { interviewcoder: [], cluely: [], levelsfyi: [], dapital: [], luel: [], kled: [] },
  },
  x: {
    mode: "disabled",
    handles: { interviewcoder: [], cluely: [], levelsfyi: [], dapital: [], luel: [], kled: [] },
    searchQueries: { interviewcoder: [], cluely: [], levelsfyi: [], dapital: [], luel: [], kled: [] },
    minEngagement: 0,
  },
  linkedin: {
    mode: "disabled",
    handles: { interviewcoder: [], cluely: [], levelsfyi: [], dapital: [], luel: [], kled: [] },
  },
  web: {
    mode: "disabled",
    searchQueries: { interviewcoder: [], cluely: [], levelsfyi: [], dapital: [], luel: [], kled: [] },
    maxResultsPerQuery: 0,
  },
  instagram: {
    mode: "disabled",
    searchQueries: { interviewcoder: [], cluely: [], levelsfyi: [], dapital: [], luel: [], kled: [] },
    minViews: 30_000,
    maxPagesPerQuery: 1,
  },
};

describe("discovery scan orchestration", () => {
  it("runs provider orchestration instead of marking every provider disabled", async () => {
    process.env.DISCOVERY_DATA_DIR = await mkdtemp(
      path.join(os.tmpdir(), "parkourforge-discovery-test-"),
    );
    const { runDiscoveryScan } = await import("../lib/discovery/scan");

    const summary = await runDiscoveryScan({
      config: baseConfig,
      providers: ["reddit"],
      dryRun: true,
    });

    assert.equal(summary.perPlatform.reddit.disabled, false);
    assert.equal(summary.perPlatform.x.disabled, false);
    assert.equal(summary.perPlatform.linkedin.disabled, false);
    assert.equal(summary.perPlatform.web.disabled, false);
  });
});

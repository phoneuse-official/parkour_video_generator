import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildDailyRemixObligations,
  dailyRemixMasterPayload,
  dailyRemixGoalSnapshot,
  dailyRemixAdmissionCapacity,
  dailyRemixSourcePayload,
  dailyRemixWorkerAccess,
  nextDailyRemixRequestKey,
} from "@/lib/dailyRemixAutomation";

describe("daily Remix obligations", () => {
  it("creates exactly four IC and four Cluely masters per UTC day", () => {
    const rows = buildDailyRemixObligations("2026-08-16", "2026-08-16");
    assert.equal(rows.length, 8);
    assert.equal(rows.filter((row) => row.brand === "interviewcoder").length, 4);
    assert.equal(rows.filter((row) => row.brand === "cluely").length, 4);
    assert.equal(rows.filter((row) => row.hardAdRequired).length, 1);
    assert.equal(rows.find((row) => row.hardAdRequired)?.requestKey, "daily-remix:2026-08-16:cluely:1");
    assert.ok(rows.filter((row) => row.brand === "interviewcoder").every((row) => !row.hardAdRequired));
  });

  it("rolls unfinished work forward by preserving every prior UTC obligation", () => {
    const rows = buildDailyRemixObligations("2026-08-14", "2026-08-16");
    assert.equal(rows.length, 24);
    assert.equal(new Set(rows.map((row) => row.requestKey)).size, 24);
    assert.equal(rows[0]?.day, "2026-08-14");
    assert.equal(rows.at(-1)?.day, "2026-08-16");
  });

  it("does not retroactively add fourth slots before the 8-pack activation day", () => {
    const rows = buildDailyRemixObligations(
      "2026-08-14",
      "2026-08-16",
      "2026-08-16",
    );
    assert.equal(rows.length, 20); // 6 + 6 historical, then 8 on activation day.
    assert.equal(rows.filter((row) => row.day === "2026-08-14").length, 6);
    assert.equal(rows.filter((row) => row.day === "2026-08-15").length, 6);
    assert.equal(rows.filter((row) => row.day === "2026-08-16").length, 8);
  });

  it("uses only the two approved Stewie assets and the brand Peter", () => {
    const rows = buildDailyRemixObligations("2026-08-16", "2026-08-16");
    assert.deepEqual(new Set(rows.map((row) => row.stewieAssetId)), new Set(["stewie_clean", "stewie_nano"]));
    assert.ok(rows.filter((row) => row.brand === "interviewcoder").every((row) => row.peterAssetId === "peter_interviewcoder"));
    assert.ok(rows.filter((row) => row.brand === "cluely").every((row) => row.peterAssetId === "peter_cluely"));
  });

  it("does not backfill when activation is after today", () => {
    assert.deepEqual(buildDailyRemixObligations("2026-08-17", "2026-08-16"), []);
  });

  it("accumulates paused/in-flight work and replaces only terminal failures", () => {
    const obligation = buildDailyRemixObligations("2026-08-16", "2026-08-16")[0]!;
    assert.equal(nextDailyRemixRequestKey(obligation, []), obligation.requestKey);
    assert.equal(nextDailyRemixRequestKey(obligation, [
      { id: "queued", status: "QUEUED", requestKey: obligation.requestKey },
    ]), null);
    assert.equal(nextDailyRemixRequestKey(obligation, [
      { id: "paused", status: "PAUSED", requestKey: obligation.requestKey },
    ]), null);
    assert.equal(nextDailyRemixRequestKey(obligation, [
      { id: "failed", status: "FAILED", requestKey: obligation.requestKey },
    ]), `${obligation.requestKey}:replacement:1`);
    assert.equal(nextDailyRemixRequestKey(obligation, [
      { id: "failed", status: "FAILED", requestKey: obligation.requestKey },
      { id: "failed2", status: "FAILED", requestKey: `${obligation.requestKey}:replacement:1` },
    ]), `${obligation.requestKey}:replacement:2`);
  });

  it("uses the authenticated loopback video worker by default", () => {
    assert.deepEqual(dailyRemixWorkerAccess({ WORKER_PROXY_TOKEN: "  proxy-secret  " }), {
      baseUrl: "http://127.0.0.1:8789",
      proxyToken: "proxy-secret",
    });
    assert.deepEqual(dailyRemixWorkerAccess({
      REMIX_DAILY_WORKER_BASE_URL: "http://127.0.0.1:9999/",
      WORKER_PROXY_TOKEN: "proxy-secret",
    }), {
      baseUrl: "http://127.0.0.1:9999",
      proxyToken: "proxy-secret",
    });
    assert.throws(
      () => dailyRemixWorkerAccess({}),
      /WORKER_PROXY_TOKEN is required/,
    );
  });

  it("preserves the catalog-issued Reel identity when selecting a source", () => {
    const selected = dailyRemixSourcePayload({
      id: "remix_DX5CXyBNaBH",
      sourceKey: "instagram:DX5CXyBNaBH",
      sourceRef: "https://www.instagram.com/reel/DX5CXyBNaBH/",
      autoDiscovered: true,
    });
    assert.equal(selected.sourceKey, "instagram:DX5CXyBNaBH");
    assert.equal(selected.sourceRef, "https://www.instagram.com/reel/DX5CXyBNaBH/");
    assert.equal(selected.selected, true);
  });

  it("binds every automated master to a 3-then-62 success contract", () => {
    const obligation = buildDailyRemixObligations("2026-08-17", "2026-08-17")
      .find((row) => row.brand === "cluely" && row.slot === 1)!;
    const payload = dailyRemixMasterPayload(
      obligation,
      { sourceKey: "instagram:canary", sourceRef: "https://www.instagram.com/reel/canary/" },
      "ad_cluely_v1",
    );
    assert.equal(payload.batchVariantTarget, 65);
    assert.equal(payload.batchVariantCanary, 3);
    assert.equal(payload.hardAdId, "ad_cluely_v1");
    assert.equal(payload.requestKey, "daily-remix:2026-08-17:cluely:1");
  });

  it("forecasts the daily 8-pack/520-video goal from success manifests", () => {
    const goal = dailyRemixGoalSnapshot("2026-08-17", [
      { day: "2026-08-17", status: "ready", target: 65, completed: 65, successDeficit: 0, ready: true },
      { day: "2026-08-17", status: "fanout", target: 65, completed: 60, successDeficit: 5, ready: false },
      { day: "2026-08-16", status: "ready", target: 65, completed: 65, successDeficit: 0, ready: true },
    ]);
    assert.deepEqual(goal, {
      day: "2026-08-17",
      targetPacks: 8,
      targetVideos: 520,
      trackedPacks: 2,
      readyPacks: 1,
      blockedPacks: 0,
      completedVideos: 125,
      successDeficit: 395,
      missingPacks: 6,
      status: "at_risk",
    });
  });

  it("pipelines masters and variants through independent capacity pools", () => {
    const capacity = dailyRemixAdmissionCapacity([
      { id: "master-live", status: "PROCESSING" },
      ...Array.from({ length: 65 }, (_, index) => ({
        id: `variant-${index}`,
        status: "QUEUED",
        parentJobId: "master-completed",
      })),
    ], {
      REMIX_DAILY_MAX_ACTIVE_MASTERS: "2",
      REMIX_DAILY_MAX_ACTIVE_VARIANTS: "130",
      REMIX_DAILY_MAX_CREATES_PER_RUN: "2",
    });
    assert.deepEqual(capacity, {
      activeMasters: 1,
      activeVariants: 65,
      maxActiveMasters: 2,
      maxActiveVariants: 130,
      createSlots: 1,
    });
  });

  it("holds new masters when the two-pack variant backlog is full", () => {
    const jobs = Array.from({ length: 130 }, (_, index) => ({
      id: `variant-${index}`,
      status: "QUEUED",
      parentJobId: index < 65 ? "master-a" : "master-b",
    }));
    const capacity = dailyRemixAdmissionCapacity(jobs);
    assert.equal(capacity.createSlots, 0);
    assert.equal(capacity.heldReason, "variant_backlog");
  });
});

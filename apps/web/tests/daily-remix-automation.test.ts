import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  REVIEWED_CLUELY_HARD_AD_ID,
  REVIEWED_CLUELY_HARD_AD_VARIANT,
  availableReviewedCluelyHardAd,
  buildDailyRemixObligations,
  dailyRemixFanoutReconcileError,
  dailyRemixMasterPayload,
  dailyRemixGoalSnapshot,
  dailyRemixAdmissionCapacity,
  dailyRemixPositiveIntegerEnv,
  dailyRemixSourcePayload,
  dailyRemixSourcesNeedRefresh,
  dailyRemixWorkerAccess,
  nextDailyRemixRequestKey,
  parseDailyRemixAutomationState,
  reconcileDailyRemixAutomation,
} from "@/lib/dailyRemixAutomation";

const DAILY_ENV_KEYS = [
  "REMIX_DAILY_AUTOMATION_ENABLED",
  "REMIX_DAILY_AUTOMATION_START_DATE",
  "REMIX_DAILY_AUTOMATION_STATE_PATH",
  "REMIX_DAILY_MAX_ACTIVE_MASTERS",
  "REMIX_DAILY_MAX_ACTIVE_VARIANTS",
  "REMIX_DAILY_MAX_CREATES_PER_RUN",
  "REMIX_DAILY_RECONCILE_MIN_INTERVAL_SEC",
  "REMIX_DAILY_WORKER_BASE_URL",
  "WORKER_PROXY_TOKEN",
] as const;

async function withDailyAutomationEnvironment(
  run: (statePath: string) => Promise<void>,
): Promise<void> {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "daily-remix-test-"));
  const automationStatePath = path.join(temporaryRoot, "daily-remix-automation.json");
  const previous = new Map(DAILY_ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.REMIX_DAILY_AUTOMATION_ENABLED = "1";
  process.env.REMIX_DAILY_AUTOMATION_STATE_PATH = automationStatePath;
  process.env.REMIX_DAILY_MAX_ACTIVE_MASTERS = "2";
  process.env.REMIX_DAILY_MAX_ACTIVE_VARIANTS = "130";
  process.env.REMIX_DAILY_MAX_CREATES_PER_RUN = "2";
  process.env.REMIX_DAILY_RECONCILE_MIN_INTERVAL_SEC = "60";
  process.env.REMIX_DAILY_WORKER_BASE_URL = "http://127.0.0.1:8789";
  process.env.WORKER_PROXY_TOKEN = "test-proxy-token";
  try {
    await run(automationStatePath);
  } finally {
    for (const key of DAILY_ENV_KEYS) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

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
      REVIEWED_CLUELY_HARD_AD_ID,
    );
    assert.equal(payload.batchVariantTarget, 65);
    assert.equal(payload.batchVariantCanary, 3);
    assert.equal(payload.hardAdId, "ad_cluely_v1");
    assert.equal(payload.requestKey, "daily-remix:2026-08-17:cluely:1");
    assert.throws(
      () => dailyRemixMasterPayload(
        obligation,
        { sourceKey: "instagram:other" },
        "ad_cluely_lookalike",
      ),
      /requires reviewed asset ad_cluely_v1/,
    );
  });

  it("selects only the exact reviewed and healthy Cluely hard ad", () => {
    const exact = {
      id: REVIEWED_CLUELY_HARD_AD_ID,
      brand: "Cluely",
      label: "Cluely · Real-time help · CLUELYPETER20",
      variant: REVIEWED_CLUELY_HARD_AD_VARIANT,
      enabled: true,
      health: "available",
    };
    assert.equal(availableReviewedCluelyHardAd([
      { id: "uploaded-lookalike", brand: "Cluely", enabled: true, health: "available" },
      exact,
    ])?.id, REVIEWED_CLUELY_HARD_AD_ID);
    assert.equal(availableReviewedCluelyHardAd([{ ...exact, health: "missing" }]), undefined);
    assert.equal(availableReviewedCluelyHardAd([{ ...exact, brand: "InterviewCoder" }]), undefined);
  });

  it("requests a formal source refresh for empty or stale catalogs", () => {
    assert.equal(dailyRemixSourcesNeedRefresh({ ok: true, sources: [] }), true);
    assert.equal(dailyRemixSourcesNeedRefresh({
      ok: true,
      sources: [{ sourceKey: "instagram:fresh" }],
      catalogStale: true,
    }), true);
    assert.equal(dailyRemixSourcesNeedRefresh({
      ok: true,
      sources: [{ sourceKey: "instagram:fresh" }],
      catalogStale: false,
    }), false);
  });

  it("treats HTTP-200 fan-out payload failures and malformed bodies as failures", () => {
    assert.deepEqual(dailyRemixFanoutReconcileError("master-a", {
      ok: false,
      stage: "blocked",
      reason: "canary_variant_failed:variant-1",
    }), {
      jobId: "master-a",
      stage: "blocked",
      reason: "canary_variant_failed:variant-1",
    });
    assert.match(
      dailyRemixFanoutReconcileError("master-b", {})?.reason ?? "",
      /ok != true/,
    );
    assert.equal(dailyRemixFanoutReconcileError("master-c", {
      ok: true,
      skipped: true,
      stage: "canary_waiting",
    }), undefined);
  });

  it("keeps v1 rollback compatibility while accepting the unshipped v2 envelope", () => {
    assert.deepEqual(parseDailyRemixAutomationState({
      version: 1,
      activatedDay: "2026-08-14",
    }, "2026-08-18"), {
      version: 1,
      activatedDay: "2026-08-14",
      eightPackActivatedDay: "2026-08-18",
      lastAttemptAt: undefined,
      lastSuccessAt: undefined,
    });
    assert.deepEqual(parseDailyRemixAutomationState({
      version: 2,
      activatedDay: "2026-08-14",
      eightPackActivatedDay: "2026-08-16",
    }, "2026-08-18"), {
      version: 1,
      activatedDay: "2026-08-14",
      eightPackActivatedDay: "2026-08-16",
      lastAttemptAt: undefined,
      lastSuccessAt: undefined,
    });
    assert.throws(
      () => parseDailyRemixAutomationState({ version: 1, activatedDay: "2026-02-30" }, "2026-08-18"),
      /Invalid UTC day/,
    );
    assert.throws(
      () => parseDailyRemixAutomationState({ version: 2, activatedDay: "2026-08-14" }, "2026-08-18"),
      /eightPackActivatedDay/,
    );
  });

  it("rejects non-canonical, non-finite, fractional, and non-positive integer env values", () => {
    assert.equal(dailyRemixPositiveIntegerEnv({}, "LIMIT", 2), 2);
    assert.equal(dailyRemixPositiveIntegerEnv({ LIMIT: "130" }, "LIMIT", 2), 130);
    for (const invalid of ["", "0", "-1", "1.5", "2e2", "Infinity", "NaN", "01"]) {
      assert.throws(
        () => dailyRemixPositiveIntegerEnv({ LIMIT: invalid }, "LIMIT", 2),
        /finite positive integer/,
      );
    }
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
      reservedVariants: 0,
      variantCapacityUsed: 65,
      availableVariantCapacity: 65,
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

  it("reserves a complete 65-variant wave for every admitted unfinished master", () => {
    const masters = ["master-a", "master-b"].map((id) => ({
      id,
      status: "COMPLETED",
      batchVariantTarget: 65,
      batchVariantCanary: 3,
      fanoutState: "canary",
    }));
    const jobs = masters.flatMap((master) => Array.from({ length: 3 }, (_, index) => ({
      id: `${master.id}-canary-${index + 1}`,
      status: "QUEUED",
      parentJobId: master.id,
    })));
    assert.deepEqual(dailyRemixAdmissionCapacity(jobs, {
      REMIX_DAILY_MAX_ACTIVE_MASTERS: "2",
      REMIX_DAILY_MAX_ACTIVE_VARIANTS: "130",
      REMIX_DAILY_MAX_CREATES_PER_RUN: "2",
    }, masters), {
      activeMasters: 0,
      activeVariants: 6,
      reservedVariants: 124,
      variantCapacityUsed: 130,
      availableVariantCapacity: 0,
      maxActiveMasters: 2,
      maxActiveVariants: 130,
      createSlots: 0,
      heldReason: "variant_backlog",
    });
  });

  it("requires a full 65-slot reservation before admitting another master", () => {
    const jobs = Array.from({ length: 66 }, (_, index) => ({
      id: `variant-${index}`,
      status: "QUEUED",
      parentJobId: "unmanaged-master",
    }));
    const capacity = dailyRemixAdmissionCapacity(jobs, {
      REMIX_DAILY_MAX_ACTIVE_MASTERS: "2",
      REMIX_DAILY_MAX_ACTIVE_VARIANTS: "130",
      REMIX_DAILY_MAX_CREATES_PER_RUN: "2",
    });
    assert.equal(capacity.availableVariantCapacity, 64);
    assert.equal(capacity.createSlots, 0);
    assert.equal(capacity.heldReason, "variant_backlog");
  });

  it("POSTs stale source refreshes, rejects logical fan-out failure, and reloads after every call", async () => {
    await withDailyAutomationEnvironment(async (automationStatePath) => {
      await writeFile(automationStatePath, JSON.stringify({
        version: 1,
        activatedDay: "2026-08-18",
        eightPackActivatedDay: "2026-08-18",
      }));
      const masters = [1, 2].map((slot) => ({
        id: `master-${slot}`,
        status: "COMPLETED",
        requestKey: `daily-remix:2026-08-18:interviewcoder:${slot}`,
        batchVariantTarget: 65,
        batchVariantCanary: 3,
        fanoutState: "canary",
      }));
      const calls: Array<{ pathname: string; method: string }> = [];
      let bootstrapReads = 0;
      let dailyJobReads = 0;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        const method = String(init?.method ?? "GET").toUpperCase();
        calls.push({ pathname: url.pathname, method });
        if (url.pathname === "/api/remix/daily/jobs") {
          dailyJobReads += 1;
          return jsonResponse({ jobs: masters });
        }
        if (url.pathname === "/api/bootstrap") {
          bootstrapReads += 1;
          return jsonResponse({ jobs: [] });
        }
        if (url.pathname === "/api/remix/sources" && method === "GET") {
          return jsonResponse({ ok: true, sources: [], catalogStale: true });
        }
        if (url.pathname === "/api/remix/sources/refresh" && method === "POST") {
          return jsonResponse({
            ok: true,
            sources: [],
            catalogStale: true,
            refreshing: true,
            started: true,
          }, 202);
        }
        if (url.pathname === "/api/hard-ads") return jsonResponse({ hardAds: [] });
        if (url.pathname === "/api/jobs/master-1/reconcile-fanout") {
          return jsonResponse({ ok: false, stage: "blocked", reason: "canary failed" });
        }
        if (url.pathname === "/api/jobs/master-2/reconcile-fanout") {
          return jsonResponse({ ok: true, skipped: true, stage: "canary_waiting" });
        }
        if (url.pathname === "/api/remix/daily/packs") {
          return jsonResponse({
            packs: Array.from({ length: 8 }, () => ({
              day: "2026-08-18",
              status: "ready",
              target: 65,
              completed: 65,
              successDeficit: 0,
              ready: true,
            })),
          });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      };
      try {
        const summary = await reconcileDailyRemixAutomation(
          new Date("2026-08-18T12:00:00.000Z"),
        );
        assert.equal(calls.some((call) => (
          call.pathname === "/api/remix/sources/refresh" && call.method === "POST"
        )), true);
        assert.equal(bootstrapReads, 3); // Initial capacity plus one read after each fan-out call.
        assert.equal(dailyJobReads, 3); // Fan-out state is refreshed with the capacity snapshot.
        assert.deepEqual(summary.fanoutReconciled, ["master-2"]);
        assert.deepEqual(summary.fanoutReconcileFailed, ["master-1"]);
        assert.deepEqual(summary.fanoutReconcileErrors, [{
          jobId: "master-1",
          stage: "blocked",
          reason: "canary failed",
        }]);
        assert.equal(summary.sourceRefreshRequested, true);
        assert.equal(summary.sourceRefreshStarted, true);
        assert.equal(summary.goal?.status, "at_risk");
        const persisted = JSON.parse(await readFile(automationStatePath, "utf8")) as {
          version?: number;
          lastSummary?: { fanoutReconcileFailed?: string[] };
        };
        assert.equal(persisted.version, 1);
        assert.deepEqual(persisted.lastSummary?.fanoutReconcileFailed, ["master-1"]);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  it("does not overwrite corrupt state and always releases its lock", async () => {
    await withDailyAutomationEnvironment(async (automationStatePath) => {
      await writeFile(automationStatePath, "{not-json");
      const originalFetch = globalThis.fetch;
      let fetchCalled = false;
      globalThis.fetch = async () => {
        fetchCalled = true;
        throw new Error("fetch must not run for corrupt state");
      };
      try {
        await assert.rejects(
          () => reconcileDailyRemixAutomation(new Date("2026-08-18T12:00:00.000Z")),
          /state is corrupt/,
        );
        assert.equal(fetchCalled, false);
        assert.equal(await readFile(automationStatePath, "utf8"), "{not-json");
        await assert.rejects(
          () => access(`${automationStatePath}.lock`),
          (error: NodeJS.ErrnoException) => error.code === "ENOENT",
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  it("rewrites v2 to rollback-safe v1 even when the tick is interval-held", async () => {
    await withDailyAutomationEnvironment(async (automationStatePath) => {
      await writeFile(automationStatePath, JSON.stringify({
        version: 2,
        activatedDay: "2026-08-18",
        eightPackActivatedDay: "2026-08-18",
        lastAttemptAt: "2026-08-18T11:59:30.000Z",
      }));
      const originalFetch = globalThis.fetch;
      let fetchCalled = false;
      globalThis.fetch = async () => {
        fetchCalled = true;
        throw new Error("interval hold must not call the Worker");
      };
      try {
        const summary = await reconcileDailyRemixAutomation(
          new Date("2026-08-18T12:00:00.000Z"),
        );
        assert.equal(summary.heldReason, "interval");
        assert.equal(fetchCalled, false);
        const persisted = JSON.parse(await readFile(automationStatePath, "utf8")) as {
          version?: number;
          eightPackActivatedDay?: string;
        };
        assert.equal(persisted.version, 1);
        assert.equal(persisted.eightPackActivatedDay, "2026-08-18");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  it("holds all new admission when the post-fan-out capacity reread fails", async () => {
    await withDailyAutomationEnvironment(async (automationStatePath) => {
      await writeFile(automationStatePath, JSON.stringify({
        version: 1,
        activatedDay: "2026-08-18",
        eightPackActivatedDay: "2026-08-18",
      }));
      const master = {
        id: "master-reload",
        status: "COMPLETED",
        requestKey: "daily-remix:2026-08-18:interviewcoder:4",
        batchVariantTarget: 65,
        batchVariantCanary: 3,
        fanoutState: "canary",
      };
      const originalFetch = globalThis.fetch;
      let bootstrapReads = 0;
      let createCalled = false;
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        const method = String(init?.method ?? "GET").toUpperCase();
        if (url.pathname === "/api/remix/daily/jobs") return jsonResponse({ jobs: [master] });
        if (url.pathname === "/api/bootstrap") {
          bootstrapReads += 1;
          return bootstrapReads === 1
            ? jsonResponse({ jobs: [] })
            : jsonResponse({ detail: "bootstrap unavailable" }, 503);
        }
        if (url.pathname === "/api/remix/sources") {
          return jsonResponse({
            ok: true,
            sources: [{ sourceKey: "instagram:fresh" }],
            catalogStale: false,
          });
        }
        if (url.pathname === "/api/hard-ads") {
          return jsonResponse({ hardAds: [{
            id: REVIEWED_CLUELY_HARD_AD_ID,
            brand: "Cluely",
            variant: REVIEWED_CLUELY_HARD_AD_VARIANT,
            enabled: true,
            health: "available",
          }] });
        }
        if (url.pathname === "/api/jobs/master-reload/reconcile-fanout") {
          return jsonResponse({ ok: true, stage: "canary" });
        }
        if (url.pathname === "/api/jobs" && method === "POST") {
          createCalled = true;
          return jsonResponse({ created: true, jobs: [] });
        }
        if (url.pathname === "/api/remix/daily/packs") return jsonResponse({ packs: [] });
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      };
      try {
        const summary = await reconcileDailyRemixAutomation(
          new Date("2026-08-18T12:00:00.000Z"),
        );
        assert.equal(createCalled, false);
        assert.equal(summary.heldReason, "fanout_capacity_reload");
        assert.deepEqual(summary.fanoutReconciled, ["master-reload"]);
        assert.deepEqual(summary.fanoutReconcileFailed, ["master-reload"]);
        assert.equal(
          summary.fanoutReconcileErrors?.some((failure) => (
            failure.stage === "capacity_reload" && failure.reason === "bootstrap unavailable"
          )),
          true,
        );
        assert.equal(summary.goal?.status, "at_risk");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });
});

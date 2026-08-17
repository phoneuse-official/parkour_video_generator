import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildDailyRemixObligations,
  dailyRemixSourcePayload,
  dailyRemixWorkerAccess,
  nextDailyRemixRequestKey,
} from "@/lib/dailyRemixAutomation";

describe("daily Remix obligations", () => {
  it("creates exactly three IC and three Cluely masters per UTC day", () => {
    const rows = buildDailyRemixObligations("2026-08-16", "2026-08-16");
    assert.equal(rows.length, 6);
    assert.equal(rows.filter((row) => row.brand === "interviewcoder").length, 3);
    assert.equal(rows.filter((row) => row.brand === "cluely").length, 3);
    assert.equal(rows.filter((row) => row.hardAdRequired).length, 1);
    assert.equal(rows.find((row) => row.hardAdRequired)?.requestKey, "daily-remix:2026-08-16:cluely:1");
    assert.ok(rows.filter((row) => row.brand === "interviewcoder").every((row) => !row.hardAdRequired));
  });

  it("rolls unfinished work forward by preserving every prior UTC obligation", () => {
    const rows = buildDailyRemixObligations("2026-08-14", "2026-08-16");
    assert.equal(rows.length, 18);
    assert.equal(new Set(rows.map((row) => row.requestKey)).size, 18);
    assert.equal(rows[0]?.day, "2026-08-14");
    assert.equal(rows.at(-1)?.day, "2026-08-16");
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
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildWorkerRows } from "../components/production/worker-status";

describe("worker status rows", () => {
  it("shows the video worker as online when health check succeeds", () => {
    const rows = buildWorkerRows(null, "online");
    const videoWorker = rows.find((row) => row.name === "Video worker");

    assert.equal(videoWorker?.status, "online");
    assert.match(videoWorker?.detail ?? "", /reachable/i);
  });

  it("shows an operator-facing setup hint when the video worker is offline", () => {
    const rows = buildWorkerRows(null, "offline");
    const videoWorker = rows.find((row) => row.name === "Video worker");

    assert.equal(videoWorker?.status, "offline");
    assert.match(videoWorker?.detail ?? "", /Start the Python video worker/i);
  });

  it("shows active production workers separately from the queue", () => {
    const rows = buildWorkerRows(
      { id: "daily-test", status: "running" },
      "online",
      { count: 2, runtime: "sqlite" },
    );
    const productionWorkers = rows.find((row) => row.name === "Production workers");

    assert.equal(productionWorkers?.status, "2 active");
    assert.match(productionWorkers?.detail ?? "", /processing Daily100/i);
  });

  it("warns when the production worker runtime is unavailable", () => {
    const rows = buildWorkerRows(
      null,
      "online",
      { count: 0, runtime: "json-fallback" },
    );
    const productionWorkers = rows.find((row) => row.name === "Production workers");

    assert.equal(productionWorkers?.status, "worker unavailable");
    assert.match(productionWorkers?.detail ?? "", /Node 22\.5\+/i);
  });

  it("shows when a running production queue is using the legacy fallback runner", () => {
    const rows = buildWorkerRows(
      { id: "daily-test", status: "running" },
      "online",
      { count: 0, runtime: "json-fallback" },
    );
    const productionWorkers = rows.find((row) => row.name === "Production workers");

    assert.equal(productionWorkers?.status, "legacy runner");
    assert.match(productionWorkers?.detail ?? "", /legacy web-process runner/i);
  });

  it("shows production worker startup while waiting for heartbeat", () => {
    const rows = buildWorkerRows(
      { id: "daily-test", status: "running" },
      "online",
      { count: 0, runtime: "sqlite", starting: true },
    );
    const productionWorkers = rows.find((row) => row.name === "Production workers");

    assert.equal(productionWorkers?.status, "starting");
    assert.match(productionWorkers?.detail ?? "", /first heartbeat/i);
  });

  it("surfaces production worker status check failures", () => {
    const rows = buildWorkerRows(
      null,
      "online",
      { count: 0, runtime: "unknown", error: "Workers API returned HTTP 500." },
    );
    const productionWorkers = rows.find((row) => row.name === "Production workers");

    assert.equal(productionWorkers?.status, "status error");
    assert.match(productionWorkers?.detail ?? "", /Workers API returned HTTP 500/i);
  });
});

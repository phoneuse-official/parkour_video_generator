import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PRODUCTION_WORKER_START_TIMEOUT_MS,
  productionWorkerStartupState,
} from "../lib/productionWorkerStartup";

describe("production worker startup state", () => {
  it("keeps startup pending before heartbeat timeout", () => {
    const state = productionWorkerStartupState({
      currentStarting: true,
      currentRuntime: "sqlite",
      responseCount: 0,
      responseRuntime: "sqlite",
      startRequestedAt: 1_000,
      now: 1_000 + PRODUCTION_WORKER_START_TIMEOUT_MS - 1,
    });

    assert.equal(state.count, 0);
    assert.equal(state.runtime, "sqlite");
    assert.equal(state.starting, true);
    assert.equal(state.timedOut, false);
  });

  it("times out when no worker heartbeats after startup", () => {
    const state = productionWorkerStartupState({
      currentStarting: true,
      currentRuntime: "sqlite",
      responseCount: 0,
      responseRuntime: "sqlite",
      startRequestedAt: 1_000,
      now: 1_000 + PRODUCTION_WORKER_START_TIMEOUT_MS,
    });

    assert.equal(state.count, 0);
    assert.equal(state.starting, false);
    assert.equal(state.timedOut, true);
  });

  it("clears startup when workers heartbeat", () => {
    const state = productionWorkerStartupState({
      currentStarting: true,
      currentRuntime: "sqlite",
      responseCount: 2,
      responseRuntime: "sqlite",
      startRequestedAt: 1_000,
      now: 1_000 + PRODUCTION_WORKER_START_TIMEOUT_MS + 10_000,
    });

    assert.equal(state.count, 2);
    assert.equal(state.starting, false);
    assert.equal(state.timedOut, false);
  });
});

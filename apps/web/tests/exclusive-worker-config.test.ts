import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

import {
  parseExclusiveWorkerConcurrency,
  resolveExclusiveWorkerConfig,
} from "../lib/exclusiveWorkerConfig";

const WEB_ROOT = "/opt/parkourforge/apps/web";

function enabledEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    CODEX_EXCLUSIVE_WORKERS: "3",
    GENERATED_DIR: "/data/parkourforge/generated",
    CODEX_REMOTE_WORKER_TOKEN: "token-1",
    ...overrides,
  } as unknown as NodeJS.ProcessEnv;
}

describe("exclusive worker concurrency flag", () => {
  it("treats unset, empty, and 0 as disabled (legacy batch path untouched)", () => {
    assert.deepEqual(parseExclusiveWorkerConcurrency(undefined), { enabled: false, concurrency: 0 });
    assert.deepEqual(parseExclusiveWorkerConcurrency(""), { enabled: false, concurrency: 0 });
    assert.deepEqual(parseExclusiveWorkerConcurrency("0"), { enabled: false, concurrency: 0 });
    assert.deepEqual(parseExclusiveWorkerConcurrency("false"), { enabled: false, concurrency: 0 });
  });

  it("clamps numeric values to 1-4", () => {
    assert.deepEqual(parseExclusiveWorkerConcurrency("1"), { enabled: true, concurrency: 1 });
    assert.deepEqual(parseExclusiveWorkerConcurrency("4"), { enabled: true, concurrency: 4 });
    assert.deepEqual(parseExclusiveWorkerConcurrency("9"), { enabled: true, concurrency: 4 });
  });

  it("enables at the default of 3 for non-numeric truthy values (A8)", () => {
    assert.deepEqual(parseExclusiveWorkerConcurrency("true"), { enabled: true, concurrency: 3 });
    assert.deepEqual(parseExclusiveWorkerConcurrency("yes"), { enabled: true, concurrency: 3 });
  });
});

describe("exclusive worker config resolution", () => {
  it("requires an explicit absolute GENERATED_DIR when enabled (A10)", () => {
    assert.throws(
      () => resolveExclusiveWorkerConfig(enabledEnv({ GENERATED_DIR: undefined }), WEB_ROOT),
      /GENERATED_DIR/,
    );
    assert.throws(
      () => resolveExclusiveWorkerConfig(enabledEnv({ GENERATED_DIR: "relative/dir" }), WEB_ROOT),
      /absolute/,
    );
  });

  it("requires the remote worker token when enabled", () => {
    assert.throws(
      () => resolveExclusiveWorkerConfig(enabledEnv({ CODEX_REMOTE_WORKER_TOKEN: "" }), WEB_ROOT),
      /CODEX_REMOTE_WORKER_TOKEN/,
    );
  });

  it("never throws while disabled so the unit can idle before rollout", () => {
    const config = resolveExclusiveWorkerConfig({} as unknown as NodeJS.ProcessEnv, WEB_ROOT);
    assert.equal(config.enabled, false);
    assert.equal(config.speedMode, false);
  });

  it("pins ledger, lock, allocator, and receipt paths to webRoot, not cwd (A6)", () => {
    const config = resolveExclusiveWorkerConfig(enabledEnv(), WEB_ROOT);
    assert.equal(config.ledgerPath, path.join(WEB_ROOT, ".local", "script-ledger.json"));
    assert.ok(config.generationLockRoot.startsWith(path.join(WEB_ROOT, ".local")));
    assert.ok(config.scriptNumberStatePath.startsWith(path.join(WEB_ROOT, ".local")));
    assert.ok(config.scriptReceiptsDir.startsWith(path.join(WEB_ROOT, ".local")));
  });

  it("honors an explicit ledger override and speed mode knob", () => {
    const config = resolveExclusiveWorkerConfig(
      enabledEnv({
        SCRIPT_GENERATION_LEDGER_PATH: "/data/parkourforge/ledger.json",
        PARKOURFORGE_SKIP_FINAL_GATE: "1",
      }),
      WEB_ROOT,
    );
    assert.equal(config.ledgerPath, "/data/parkourforge/ledger.json");
    assert.equal(config.speedMode, true);
  });

  it("keeps the progress throttle at or above 500ms (A4)", () => {
    const config = resolveExclusiveWorkerConfig(enabledEnv(), WEB_ROOT);
    assert.ok(config.progressThrottleMs >= 500);
  });

  it("defaults whole-box render jobs to one and clamps the explicit knob", () => {
    assert.equal(resolveExclusiveWorkerConfig(enabledEnv(), WEB_ROOT).renderJobConcurrency, 1);
    assert.equal(
      resolveExclusiveWorkerConfig(
        enabledEnv({ EXCLUSIVE_RENDER_JOB_CONCURRENCY: "3" }),
        WEB_ROOT,
      ).renderJobConcurrency,
      3,
    );
    assert.equal(
      resolveExclusiveWorkerConfig(
        enabledEnv({ EXCLUSIVE_RENDER_JOB_CONCURRENCY: "99" }),
        WEB_ROOT,
      ).renderJobConcurrency,
      4,
    );
  });
});

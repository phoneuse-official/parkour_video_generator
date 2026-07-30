import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DIVERSIFY_OPENING_ENV,
  DIVERSIFY_OPENING_TRUTHY_VALUES,
  fnv1a64,
  isOpeningDiversificationEnabled,
  pickOpeningFrameFile,
  seededIndex,
} from "../lib/openingDiversification";
import {
  OPENING_FRAME_FILES_BY_COMPANY,
  openingFrameAssetParts,
  openingFrameAssetPath,
  openingFrameDiversificationPool,
  openingFramePool,
} from "../lib/openingFrame";
import { resolveExclusiveWorkerConfig } from "../lib/exclusiveWorkerConfig";

const WEB_ROOT = "/opt/parkourforge/apps/web";

function workerEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    CODEX_EXCLUSIVE_WORKERS: "3",
    GENERATED_DIR: "/data/parkourforge/generated",
    CODEX_REMOTE_WORKER_TOKEN: "token-1",
    ...overrides,
  } as unknown as NodeJS.ProcessEnv;
}

describe("PARKOURFORGE_DIVERSIFY_OPENING flag parsing", () => {
  it("is off for unset, empty, and non-truthy values (default-off contract)", () => {
    assert.equal(isOpeningDiversificationEnabled({}), false);
    assert.equal(isOpeningDiversificationEnabled({ [DIVERSIFY_OPENING_ENV]: "" }), false);
    assert.equal(isOpeningDiversificationEnabled({ [DIVERSIFY_OPENING_ENV]: "0" }), false);
    assert.equal(isOpeningDiversificationEnabled({ [DIVERSIFY_OPENING_ENV]: "false" }), false);
    assert.equal(isOpeningDiversificationEnabled({ [DIVERSIFY_OPENING_ENV]: "off" }), false);
    assert.equal(isOpeningDiversificationEnabled({ [DIVERSIFY_OPENING_ENV]: "maybe" }), false);
  });

  it("is on for the shared truthy grammar 1/true/yes/on (case/whitespace tolerated)", () => {
    for (const value of ["1", " 1 ", "true", "TRUE", "yes", "on", " On "]) {
      assert.equal(isOpeningDiversificationEnabled({ [DIVERSIFY_OPENING_ENV]: value }), true, value);
    }
  });

  it("parses the SAME grammar as the Python worker (cross-pipeline parity)", () => {
    // A value one pipeline accepts and the other rejects would silently
    // half-enable the rollout from a shared VPS env file. Pin the TS truthy
    // set against the Python source of truth.
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const pySource = readFileSync(
      path.resolve(testDir, "../../../services/video-worker/app/variant_visual_profile.py"),
      "utf8",
    );
    const match = /def diversify_opening_enabled\(\)[\s\S]*?in \{([^}]+)\}/.exec(pySource);
    assert.ok(match, "diversify_opening_enabled truthy set not found in variant_visual_profile.py");
    const pythonSet = new Set(
      match[1].split(",").map((token) => token.trim().replace(/^["']|["']$/g, "")).filter(Boolean),
    );
    assert.deepEqual(
      new Set(DIVERSIFY_OPENING_TRUTHY_VALUES),
      pythonSet,
      "TS and Python truthy grammars diverged",
    );
  });

  it("resolves once at worker boot like speedMode (default off)", () => {
    assert.equal(resolveExclusiveWorkerConfig(workerEnv(), WEB_ROOT).diversifyOpening, false);
    for (const value of ["1", "true", "yes", "on"]) {
      assert.equal(
        resolveExclusiveWorkerConfig(
          workerEnv({ PARKOURFORGE_DIVERSIFY_OPENING: value }),
          WEB_ROOT,
        ).diversifyOpening,
        true,
        value,
      );
    }
  });
});

describe("fnv1a64 seeding (design §1: deterministic, no Math.random)", () => {
  it("matches the FNV-1a 64 reference vectors", () => {
    // Offset basis for the empty string; canonical single-byte vector for "a".
    // (BigInt() form: the web tsconfig targets pre-ES2020, no bigint literals.)
    assert.equal(fnv1a64(""), BigInt("0xcbf29ce484222325"));
    assert.equal(fnv1a64("a"), BigInt("0xaf63dc4c8601ec8c"));
  });

  it("is stable across calls and differs across variant ids", () => {
    assert.equal(fnv1a64("dapital-0001-angle"), fnv1a64("dapital-0001-angle"));
    assert.notEqual(fnv1a64("dapital-0001-angle"), fnv1a64("dapital-0002-angle"));
  });

  it("seededIndex is bounded and degenerate lengths pick 0", () => {
    for (const seed of ["a", "b", "dapital-0417-x", "cluely-0002-y"]) {
      const index = seededIndex(seed, 5);
      assert.ok(index >= 0 && index < 5);
      assert.equal(index, seededIndex(seed, 5));
    }
    assert.equal(seededIndex("anything", 1), 0);
    assert.equal(seededIndex("anything", 0), 0);
  });
});

describe("opening-frame pool (flag-off neutrality)", () => {
  it("unseeded callers keep the exact legacy files", () => {
    // These are the pre-pool hardcoded lookups; index 0 of each pool must
    // stay byte-identical for every caller that does not pass a seed.
    assert.deepEqual(openingFrameAssetParts("dapital"), [
      "opening-frame",
      "dapital-peter-stewie-bull.png",
    ]);
    assert.deepEqual(openingFrameAssetParts("cluely"), [
      "opening-frame",
      "cluely-peter-stewie-blue.png",
    ]);
    assert.deepEqual(openingFrameAssetParts(undefined), [
      "opening-frame",
      "peter-stewie-living-room.png",
    ]);
    assert.equal(
      openingFrameAssetPath("dapital"),
      "assets/opening-frame/dapital-peter-stewie-bull.png",
    );
  });

  it("a resolved props value pins the composition pool to that single file", () => {
    assert.deepEqual(openingFramePool("dapital", "custom.png"), ["custom.png"]);
    assert.deepEqual(openingFrameAssetParts("dapital", "custom.png"), [
      "opening-frame",
      "custom.png",
    ]);
  });

  it("an explicit pin (resume/operator) short-circuits the seeded pick", () => {
    assert.equal(
      pickOpeningFrameFile("dapital", "persisted-pick.png", "playbook.png", "any-variant"),
      "persisted-pick.png",
    );
  });

  it("seeded pick is deterministic, in-pool, and reaches every entry", () => {
    const pool = ["a.png", "b.png", "c.png", "d.png"];
    const seen = new Set<string>();
    for (let i = 0; i < 64; i += 1) {
      const seed = `variant-${i}`;
      const first = pool[seededIndex(seed, pool.length)];
      const second = pool[seededIndex(seed, pool.length)];
      assert.equal(first, second);
      assert.ok(pool.includes(first));
      seen.add(first);
    }
    assert.equal(seen.size, pool.length);
  });

  it("single-file pools degrade to the legacy pick under any seed", () => {
    for (const [companyId, pool] of Object.entries(OPENING_FRAME_FILES_BY_COMPANY)) {
      if (pool.length === 1) {
        assert.equal(pickOpeningFrameFile(companyId, null, null, "seed-x"), pool[0]);
      }
    }
    assert.equal(
      pickOpeningFrameFile("dapital", null, null, "dapital-0001-any"),
      openingFrameAssetParts("dapital")[1],
    );
  });
});

describe("diversification pool (the playbook file is a MEMBER, never a pin)", () => {
  it("playbook default joins the pool at index 0 and map entries widen it", () => {
    // Regression for the pool-permanently-dead bug: every production playbook
    // is REQUIRED to carry openingFrameFile, so treating it as a pin
    // collapsed every brand's pool to one file forever.
    assert.deepEqual(
      openingFrameDiversificationPool("dapital", "dapital-peter-stewie-bull.png"),
      ["dapital-peter-stewie-bull.png"],
    );
    // A hypothetical widened map keeps the playbook file as index 0, deduped.
    OPENING_FRAME_FILES_BY_COMPANY["__test-brand"] = ["pb.png", "b.png", "c.png"];
    try {
      assert.deepEqual(
        openingFrameDiversificationPool("__test-brand", "pb.png"),
        ["pb.png", "b.png", "c.png"],
      );
      assert.deepEqual(
        openingFrameDiversificationPool("__test-brand", "other.png"),
        ["other.png", "pb.png", "b.png", "c.png"],
      );
      // The seeded pick actually reaches the widened entries even though a
      // playbook default is present (the exact behavior that used to be dead).
      const seen = new Set<string>();
      for (let index = 0; index < 64; index += 1) {
        seen.add(pickOpeningFrameFile("__test-brand", null, "pb.png", `variant-${index}`));
      }
      assert.equal(seen.size, 3);
    } finally {
      delete OPENING_FRAME_FILES_BY_COMPANY["__test-brand"];
    }
  });

  it("a playbook-only brand (not in the map) keeps its playbook cover, not the generic default", () => {
    assert.deepEqual(
      openingFrameDiversificationPool("new-brand", "new-brand-cover.png"),
      ["new-brand-cover.png"],
    );
    assert.equal(
      pickOpeningFrameFile("new-brand", null, "new-brand-cover.png", "seed"),
      "new-brand-cover.png",
    );
  });

  it("no playbook and no map entry falls back to the legacy default file", () => {
    assert.deepEqual(openingFrameDiversificationPool("unknown", null), [
      "peter-stewie-living-room.png",
    ]);
  });
});

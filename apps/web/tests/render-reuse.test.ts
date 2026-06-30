import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canReuseExistingRender } from "../lib/renderReuse";

const fileStats = (size: number, mtimeMs: number) => ({
  isFile: () => true,
  size,
  mtimeMs,
});

describe("render reuse", () => {
  it("requires an explicit caller opt-in", () => {
    assert.equal(canReuseExistingRender({
      reuseExistingRender: false,
      inputPropsMtimeMs: 100,
      outputStats: fileStats(1024, 200),
    }), false);
  });

  it("does not reuse missing, non-file, empty, or stale renders", () => {
    assert.equal(canReuseExistingRender({
      reuseExistingRender: true,
      inputPropsMtimeMs: 100,
      outputStats: null,
    }), false);
    assert.equal(canReuseExistingRender({
      reuseExistingRender: true,
      inputPropsMtimeMs: 100,
      outputStats: { isFile: () => false, size: 1024, mtimeMs: 200 },
    }), false);
    assert.equal(canReuseExistingRender({
      reuseExistingRender: true,
      inputPropsMtimeMs: 100,
      outputStats: fileStats(0, 200),
    }), false);
    assert.equal(canReuseExistingRender({
      reuseExistingRender: true,
      inputPropsMtimeMs: 200,
      outputStats: fileStats(1024, 100),
    }), false);
  });

  it("reuses a non-empty render that is current with the generated props", () => {
    assert.equal(canReuseExistingRender({
      reuseExistingRender: true,
      inputPropsMtimeMs: 200,
      outputStats: fileStats(1024, 200),
    }), true);
    assert.equal(canReuseExistingRender({
      reuseExistingRender: true,
      inputPropsMtimeMs: 200,
      outputStats: fileStats(1024, 300),
    }), true);
  });
});

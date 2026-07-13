import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { requireExclusiveBatchRequestKey } from "@/lib/exclusiveBatchRequestKey";

describe("exclusive paid batch request keys", () => {
  it("requires a stable, bounded idempotency key", () => {
    assert.equal(
      requireExclusiveBatchRequestKey(" exclusive:dapital:canary-3 "),
      "exclusive:dapital:canary-3",
    );
    for (const value of [null, undefined, "", "short", "contains space", "x".repeat(121)]) {
      assert.throws(() => requireExclusiveBatchRequestKey(value), /Idempotency-Key is required/);
    }
  });
});

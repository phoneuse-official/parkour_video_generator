import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ExclusiveBatchRequestIdempotency } from "@/components/create/exclusive-batch-request-idempotency";

describe("exclusive batch UI request idempotency", () => {
  function tracker() {
    let next = 0;
    return new ExclusiveBatchRequestIdempotency((clientId) =>
      `exclusive:${clientId}:request-${++next}`);
  }

  it("retains the pending key after an ambiguous failure and clears it only after success", () => {
    const requests = tracker();
    const semantics = { clientId: "dapital", count: 3, renderConcurrency: 1 };
    const first = requests.begin(semantics);

    requests.markFailed(first);
    assert.equal(requests.begin(semantics), first);

    requests.markSucceeded(first);
    assert.notEqual(requests.begin(semantics), first);
  });

  it("rotates the key when client, count, or concurrency changes", () => {
    const requests = tracker();
    const base = { clientId: "dapital", count: 3, renderConcurrency: 1 };
    const keys = new Set([
      requests.begin(base),
      requests.begin({ ...base, clientId: "cluely" }),
      requests.begin({ ...base, count: 10 }),
      requests.begin({ ...base, renderConcurrency: 2 }),
    ]);
    assert.equal(keys.size, 4);
  });

  it("does not let an older response clear a newer semantic request", () => {
    const requests = tracker();
    const oldKey = requests.begin({ clientId: "dapital", count: 3, renderConcurrency: 1 });
    const newSemantics = { clientId: "dapital", count: 10, renderConcurrency: 1 };
    const newKey = requests.begin(newSemantics);

    requests.markSucceeded(oldKey);
    assert.equal(requests.begin(newSemantics), newKey);
  });
});

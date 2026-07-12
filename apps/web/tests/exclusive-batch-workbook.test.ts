import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  exclusiveVariantId,
  readJsonExclusiveScripts,
} from "../lib/exclusiveBatchWorkbook";

describe("exclusive batch JSON workbooks", () => {
  it("preserves a safe server-reserved variantId exactly", () => {
    const rows = readJsonExclusiveScripts(JSON.stringify({
      scripts: [
        {
          number: 42,
          angle: "Late market signal",
          script: "Peter: Reserved script.",
          variantId: "reserved-042-stable-output-id",
        },
      ],
    }), { start: 1, limit: 10 });

    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.variantId, "reserved-042-stable-output-id");
    assert.equal(exclusiveVariantId(rows[0]!.number, rows[0]!.angle), "xlsx-042-late-market-signal");
  });

  it("drops unsafe variantIds instead of allowing them into output paths", () => {
    const rows = readJsonExclusiveScripts(JSON.stringify([
      {
        number: 1,
        angle: "Traversal",
        script: "Stewie: This row must not control a path.",
        variantId: "../../outside",
      },
    ]), { start: 1, limit: 10 });

    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.variantId, undefined);
  });
});

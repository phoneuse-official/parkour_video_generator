import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  exclusiveBatchResultPublishAuthority,
  filterReadyExclusiveRunRenders,
  isExclusivePublishReady,
} from "../lib/exclusiveReadyDelivery";

describe("Exclusive ready-only delivery", () => {
  it("requires the authoritative ready flag, pass status, and score threshold", () => {
    assert.equal(isExclusivePublishReady({ readyToPost: true, qaStatus: "pass", gateScore: 90 }), true);
    assert.equal(isExclusivePublishReady({ readyToPost: true, qaStatus: "repair", gateScore: 90 }), false);
    assert.equal(isExclusivePublishReady({ readyToPost: true, qaStatus: "pass", gateScore: 84 }), false);
    assert.equal(isExclusivePublishReady({ readyToPost: false, qaStatus: "pass", gateScore: 95 }), false);
  });

  it("uses exact ready run outputs instead of a contiguous script-number range", () => {
    const renders = [
      { file: "dapital-xlsx-002-a.mp4", variantId: "xlsx-002-a", readyToPost: true, gate: "pass", gateScore: 91 },
      { file: "dapital-xlsx-099-b.mp4", variantId: "xlsx-099-b", readyToPost: true, gate: "pass", gateScore: 93 },
      { file: "dapital-xlsx-003-c.mp4", variantId: "xlsx-003-c", readyToPost: true, gate: "pass", gateScore: 95 },
      { file: "dapital-xlsx-100-repair.mp4", variantId: "xlsx-100-repair", readyToPost: false, gate: "repair", gateScore: 72 },
    ];
    const selected = filterReadyExclusiveRunRenders(renders, [
      {
        variantId: "xlsx-002-a",
        videoPath: "/renders/dapital-xlsx-002-a.mp4",
        publishAuthority: { readyToPost: true, qaStatus: "pass", gateScore: 91 },
      },
      {
        variantId: "xlsx-099-b",
        videoPath: "/renders/dapital-xlsx-099-b.mp4",
        publishAuthority: { readyToPost: true, qaStatus: "pass", gateScore: 93 },
      },
      {
        variantId: "xlsx-100-repair",
        videoPath: "/renders/dapital-xlsx-100-repair.mp4",
        publishAuthority: { readyToPost: false, qaStatus: "repair", gateScore: 72 },
      },
    ]);
    assert.deepEqual(selected.map((render) => render.variantId), ["xlsx-002-a", "xlsx-099-b"]);
  });

  it("normalizes the real CLI batch-output shape before runId delivery filtering", () => {
    const cliBatchResult = {
      number: 2,
      variantId: "xlsx-002-a",
      status: "done",
      outputPath: "/renders/dapital-xlsx-002-a.mp4",
      qaStatus: "pass",
      gateScore: 91,
      publishReady: true,
    };
    const publishAuthority = exclusiveBatchResultPublishAuthority(cliBatchResult);
    assert.deepEqual(publishAuthority, {
      readyToPost: true,
      qaStatus: "pass",
      gateScore: 91,
    });

    const selected = filterReadyExclusiveRunRenders([
      {
        file: "dapital-xlsx-002-a.mp4",
        variantId: "xlsx-002-a",
        readyToPost: true,
        gate: "pass",
        gateScore: 91,
      },
    ], [{
      variantId: cliBatchResult.variantId,
      videoPath: cliBatchResult.outputPath,
      publishAuthority,
    }]);
    assert.equal(selected.length, 1);
  });
});

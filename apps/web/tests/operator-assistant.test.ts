import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildRulesPayload } from "../lib/operatorAssistant";

const idleOverview = {
  workload: {
    lanes: [
      { id: "remix", running: 0, waiting: 0 },
      { id: "exclusive", running: 0, waiting: 0 },
      { id: "production", running: 0, waiting: 0 },
    ],
  },
};

describe("operator assistant rules", () => {
  it("treats an empty scheduler as available capacity instead of a resource hold", () => {
    const payload = buildRulesPayload(idleOverview, "no queued scheduler task", 0, 0, "en");
    const chinese = buildRulesPayload(idleOverview, "no queued scheduler task", 0, 0, "zh");

    assert.equal(payload.headline, "VPS is idle and ready");
    assert.deepEqual(payload.warnings, []);
    assert.match(payload.recommendedActions[0]!, /spare capacity/i);
    assert.equal(chinese.headline, "VPS 空闲，可以接收任务");
    assert.deepEqual(chinese.warnings, []);
  });

  it("keeps real scheduler gate failures visible", () => {
    const payload = buildRulesPayload(idleOverview, "available RAM 2.0GB < 8GB", 1, 0, "en");

    assert.equal(payload.headline, "VPS is busy; hold heavy launches");
    assert.match(payload.warnings[0]!, /available RAM/);
  });
});

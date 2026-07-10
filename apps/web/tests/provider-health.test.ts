import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { providerRowsFromOverview } from "@/lib/providers/authoritativeHealth";
import { providerPlanLabel } from "@/lib/providers/health";

describe("provider health diagnostics", () => {
  it("reads Apify plan ids instead of rendering object strings", () => {
    assert.equal(providerPlanLabel({ id: "STARTER", tier: "BRONZE" }), "STARTER");
    assert.equal(providerPlanLabel({ displayName: "Starter" }), "Starter");
    assert.equal(providerPlanLabel({ unknown: true }), undefined);
  });

  it("accepts only complete provider rows from the VPS overview", () => {
    const rows = providerRowsFromOverview({
      health: {
        providerKeys: {
          providers: [
            {
              name: "Apify",
              configured: true,
              required: true,
              status: "healthy",
              checkedAt: "2026-07-10T00:00:00.000Z",
              detail: "API reachable.",
              account: "account-name",
              plan: "STARTER",
            },
            { name: "Incomplete" },
          ],
        },
      },
    });
    assert.deepEqual(rows.map(({ name, status, account, plan }) => ({ name, status, account, plan })), [
      { name: "Apify", status: "healthy", account: "account-name", plan: "STARTER" },
    ]);
  });
});

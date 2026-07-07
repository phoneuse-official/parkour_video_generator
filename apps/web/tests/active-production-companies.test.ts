import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ACTIVE_PRODUCTION_COMPANY_CONFIGS,
  PAUSED_CONTENT_COMPANY_IDS,
  isActiveProductionCompanyId,
} from "../config/brand";
import { growthTopicsForCompany } from "../config/growthContent";

describe("active production companies", () => {
  it("keeps paused brands out of Ideas and Production automation", () => {
    assert.deepEqual(
      ACTIVE_PRODUCTION_COMPANY_CONFIGS.map((company) => company.id),
      ["interviewcoder", "cluely", "dapital"],
    );
    assert.deepEqual([...PAUSED_CONTENT_COMPANY_IDS], ["levelsfyi", "luel", "kled"]);
    assert.equal(isActiveProductionCompanyId("levelsfyi"), false);
    assert.equal(isActiveProductionCompanyId("luel"), false);
    assert.equal(isActiveProductionCompanyId("kled"), false);
  });

  it("defines non-ad growth topic lanes for every active company", () => {
    for (const company of ACTIVE_PRODUCTION_COMPANY_CONFIGS) {
      assert.ok(growthTopicsForCompany(company.id).length >= 3, company.id);
    }
  });
});

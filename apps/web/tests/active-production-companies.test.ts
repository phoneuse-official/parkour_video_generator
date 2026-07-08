import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ACTIVE_PRODUCTION_COMPANY_CONFIGS,
  PAUSED_CONTENT_COMPANY_IDS,
  isActiveProductionCompanyId,
} from "../config/brand";
import {
  growthCompanySourceFit,
  growthKeywordFromSource,
  growthSourceTakeaway,
  growthTitleFromSource,
  growthTopicsForCompany,
} from "../config/growthContent";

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

  it("derives growth titles and keywords from the source angle", () => {
    const topic = growthTopicsForCompany("interviewcoder")[0];
    const source = {
      platform: "x",
      title: "Google recruiters are changing phone screens after the AI hiring surge",
      text: "Thread about coding interviews.",
      query: "software engineer interview news filter:media",
    };
    assert.equal(
      growthTitleFromSource(source, topic),
      "live interview panic: Google recruiters are changing phone screens after the AI hiring",
    );
    assert.equal(
      growthKeywordFromSource(source, topic),
      "coding interview tips Google recruiters are changing phone screens after the AI hiring surge",
    );
    assert.match(growthSourceTakeaway(source, topic), /^X angle: Google recruiters/);
  });

  it("keeps Dapital growth sources in finance and trading lanes", () => {
    assert.equal(
      growthCompanySourceFit("dapital", "ChatGPT Drops Below 50%: AI Assistant Market Share 2026"),
      false,
    );
    assert.equal(
      growthCompanySourceFit("dapital", "Social Crypto Trading App Fomo Raises $75M as SEC Clears Non-Custodial Wallets"),
      true,
    );
  });
});

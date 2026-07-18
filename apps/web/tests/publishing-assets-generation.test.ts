import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { publishingAssetProfileKey } from "@/lib/publishingAssetGeneration";

describe("standalone publishing asset profile keys", () => {
  it("is stable across harmless profile-label formatting differences", () => {
    const canonical = publishingAssetProfileKey({
      companyId: "dapital",
      platform: "tiktok",
      profileLabel: "Dapital Markets One",
      vertical: "Global market education",
      language: "en",
    });
    const reformatted = publishingAssetProfileKey({
      companyId: "dapital",
      platform: "tiktok",
      profileLabel: "  @DAPITAL   MARKETS ONE  ",
      vertical: "  GLOBAL   MARKET EDUCATION ",
      language: "EN",
    });

    assert.equal(reformatted, canonical);
    assert.match(canonical, /^asset-profile:dapital:tiktok:[0-9a-f]{20}$/);
  });

  it("separates labels, platforms, and companies into distinct namespaces", () => {
    const base = publishingAssetProfileKey({
      companyId: "dapital",
      platform: "tiktok",
      profileLabel: "Markets One",
      vertical: "global market education",
      language: "en",
    });
    const keys = new Set([
      base,
      publishingAssetProfileKey({
        companyId: "dapital",
        platform: "tiktok",
        profileLabel: "Markets Two",
        vertical: "global market education",
        language: "en",
      }),
      publishingAssetProfileKey({
        companyId: "dapital",
        platform: "instagram",
        profileLabel: "Markets One",
        vertical: "global market education",
        language: "en",
      }),
      publishingAssetProfileKey({
        companyId: "cluely",
        platform: "tiktok",
        profileLabel: "Markets One",
        vertical: "global market education",
        language: "en",
      }),
      publishingAssetProfileKey({
        companyId: "dapital",
        platform: "tiktok",
        profileLabel: "Markets One",
        vertical: "crypto education",
        language: "en",
      }),
      publishingAssetProfileKey({
        companyId: "dapital",
        platform: "tiktok",
        profileLabel: "Markets One",
        vertical: "global market education",
        language: "zh",
      }),
    ]);

    assert.equal(keys.size, 6);
  });

  it("rejects empty and overlong labels", () => {
    assert.throws(
      () => publishingAssetProfileKey({
        companyId: "dapital",
        platform: "tiktok",
        profileLabel: "   ",
        vertical: "global market education",
        language: "en",
      }),
      /profileLabel must contain 1 to 80 characters/,
    );
    assert.throws(
      () => publishingAssetProfileKey({
        companyId: "dapital",
        platform: "tiktok",
        profileLabel: "x".repeat(81),
        vertical: "global market education",
        language: "en",
      }),
      /profileLabel must contain 1 to 80 characters/,
    );
  });
});

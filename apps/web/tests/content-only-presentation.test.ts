import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveContentOnlyPresentation } from "../lib/contentOnlyPresentation";

describe("content-only render presentation", () => {
  it("removes company character overrides, branded cover, and Dapital chrome for zero-ad scripts", () => {
    const presentation = resolveContentOnlyPresentation({
      companyId: "dapital",
      companyAssetFolder: "dapital",
      openingFrameFile: "dapital-peter-stewie-bull.png",
      integrationStyle: "none",
    });

    assert.equal(presentation.contentOnly, true);
    assert.equal(presentation.characterAssetFolder, "content-only");
    assert.equal(presentation.openingFramePath, "assets/opening-frame/peter-stewie-living-room.png");
    assert.equal(presentation.showDapitalBrandLayer, false);
  });

  it("keeps the existing branded presentation byte-shaped for every other style", () => {
    const presentation = resolveContentOnlyPresentation({
      companyId: "cluely",
      companyAssetFolder: "cluely",
      openingFrameFile: "cluely-peter-stewie-blue.png",
      integrationStyle: "receipt",
    });

    assert.equal(presentation.contentOnly, false);
    assert.equal(presentation.characterAssetFolder, "cluely");
    assert.equal(presentation.openingFramePath, "assets/opening-frame/cluely-peter-stewie-blue.png");
    assert.equal(presentation.showDapitalBrandLayer, false);
  });
});

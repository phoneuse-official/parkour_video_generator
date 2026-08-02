import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  characterAssetFolderForLine,
  resolveContentOnlyPresentation,
} from "../lib/contentOnlyPresentation";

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

  it("delays branded presentation until the first signed product beat", () => {
    const presentation = resolveContentOnlyPresentation({
      companyId: "cluely",
      companyAssetFolder: "cluely",
      openingFrameFile: "cluely-peter-stewie-blue.png",
      integrationStyle: "receipt",
      firstOfficialLineNumber: 9,
    });

    assert.equal(presentation.contentOnly, false);
    assert.equal(presentation.characterAssetFolder, "cluely");
    assert.equal(presentation.openingFramePath, "assets/opening-frame/peter-stewie-living-room.png");
    assert.equal(presentation.showDapitalBrandLayer, false);
    assert.equal(presentation.brandStartLineNumber, 9);
    assert.equal(characterAssetFolderForLine(presentation, 8), "content-only");
    assert.equal(characterAssetFolderForLine(presentation, 9), "cluely");
  });

  it("preserves legacy always-branded output when no integration contract exists", () => {
    const presentation = resolveContentOnlyPresentation({
      companyId: "dapital",
      companyAssetFolder: "dapital",
      openingFrameFile: "dapital-peter-stewie-bull.png",
    });

    assert.equal(presentation.openingFramePath, "assets/opening-frame/dapital-peter-stewie-bull.png");
    assert.equal(presentation.brandStartLineNumber, undefined);
    assert.equal(characterAssetFolderForLine(presentation, 1), "dapital");
    assert.equal(presentation.showDapitalBrandLayer, true);
  });
});

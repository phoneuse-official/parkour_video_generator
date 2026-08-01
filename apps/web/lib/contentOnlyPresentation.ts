import { openingFrameAssetPath } from "@/lib/openingFrame";

export type ContentOnlyPresentation = {
  contentOnly: boolean;
  characterAssetFolder: string;
  openingFramePath: string;
  showDapitalBrandLayer: boolean;
};

/**
 * integration_style=none is a zero-ad contract, not merely a dialogue rule.
 * Keep the decision deterministic and driven by the signed render authority:
 * neutral characters, neutral cover frame, and no persistent brand chrome.
 */
export function resolveContentOnlyPresentation(params: {
  companyId: string;
  companyAssetFolder: string;
  openingFrameFile?: string;
  integrationStyle?: string;
}): ContentOnlyPresentation {
  const contentOnly = params.integrationStyle === "none";
  return {
    contentOnly,
    // This deliberately does not match a company override folder, so
    // CharacterLayer falls back to the global, unbranded Peter/Stewie art.
    characterAssetFolder: contentOnly ? "content-only" : params.companyAssetFolder,
    openingFramePath: contentOnly
      ? openingFrameAssetPath()
      : openingFrameAssetPath(params.companyId, params.openingFrameFile),
    showDapitalBrandLayer: !contentOnly && params.companyId === "dapital",
  };
}

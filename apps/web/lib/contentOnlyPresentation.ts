import { openingFrameAssetPath } from "@/lib/openingFrame";

export type ContentOnlyPresentation = {
  contentOnly: boolean;
  characterAssetFolder: string;
  openingFramePath: string;
  showDapitalBrandLayer: boolean;
  /**
   * Topic-card integrations are editorial until their first signed product
   * beat. Keep the cover, characters, and persistent chrome neutral before
   * this line so cameo/punchline videos do not read as ads from frame one.
   * Undefined preserves the legacy always-branded presentation.
   */
  brandStartLineNumber?: number;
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
  firstOfficialLineNumber?: number;
}): ContentOnlyPresentation {
  const contentOnly = params.integrationStyle === "none";
  const delayedBranding = !contentOnly &&
    Boolean(params.integrationStyle) &&
    Number.isInteger(params.firstOfficialLineNumber) &&
    Number(params.firstOfficialLineNumber) > 1;
  return {
    contentOnly,
    // This deliberately does not match a company override folder, so
    // CharacterLayer falls back to the global, unbranded Peter/Stewie art.
    characterAssetFolder: contentOnly ? "content-only" : params.companyAssetFolder,
    openingFramePath: contentOnly || delayedBranding
      ? openingFrameAssetPath()
      : openingFrameAssetPath(params.companyId, params.openingFrameFile),
    showDapitalBrandLayer: !contentOnly && params.companyId === "dapital",
    ...(delayedBranding
      ? { brandStartLineNumber: Number(params.firstOfficialLineNumber) }
      : {}),
  };
}

export function characterAssetFolderForLine(
  presentation: ContentOnlyPresentation,
  lineNumber: number,
): string {
  if (
    presentation.brandStartLineNumber !== undefined &&
    lineNumber < presentation.brandStartLineNumber
  ) {
    return "content-only";
  }
  return presentation.characterAssetFolder;
}

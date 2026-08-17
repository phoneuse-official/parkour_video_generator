export const UNKNOWN_REMIX_PETER_ASSET = "peter_unknown";

const PETER_LABELS: Record<string, string> = {
  peter_interviewcoder: "InterviewCoder Peter",
  peter_cluely: "Cluely Peter",
  peter_dapital: "Dapital Peter",
  peter_levels_fyi: "levels.fyi Peter",
  peter_kled: "KLED Peter",
  peter_clean: "Default Peter",
  [UNKNOWN_REMIX_PETER_ASSET]: "Unclassified Peter",
};

export function peterAssetIdFromCharacterIds(value: unknown): string {
  if (!Array.isArray(value)) return UNKNOWN_REMIX_PETER_ASSET;
  const peter = value
    .map((item) => String(item ?? "").trim().toLowerCase())
    .find((item) => item.startsWith("peter_"));
  return peter || UNKNOWN_REMIX_PETER_ASSET;
}

export function remixPeterAssetLabel(assetId: string): string {
  const normalized = String(assetId || UNKNOWN_REMIX_PETER_ASSET).trim().toLowerCase();
  if (PETER_LABELS[normalized]) return PETER_LABELS[normalized];
  return normalized
    .replace(/^peter_/, "")
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ") + " Peter";
}


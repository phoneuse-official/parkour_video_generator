import type { StewieAssetVariantId } from "@/lib/types";

export type StewieAssetVariant = {
  id: StewieAssetVariantId;
  label: string;
  file: string;
};

export const STEWIE_ASSET_VARIANTS: StewieAssetVariant[] = [
  {
    id: "stewie_clean",
    label: "Stewie Clean",
    file: "characters/stewie_clean.png",
  },
  {
    id: "stewie_nano",
    label: "Stewie Nano",
    file: "characters/stewie_nano.png",
  },
];

export const STEWIE_ASSET_VARIANT_IDS = STEWIE_ASSET_VARIANTS.map((item) => item.id);

export function stewieAssetFileForVariantId(id: StewieAssetVariantId | undefined): string {
  return STEWIE_ASSET_VARIANTS.find((item) => item.id === id)?.file ?? STEWIE_ASSET_VARIANTS[0].file;
}

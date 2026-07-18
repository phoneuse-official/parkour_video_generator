import "server-only";

import sharp from "sharp";

import type { AvatarCharacterKind } from "@/lib/companyCharacterAssets";

const AVATAR_SIZE = 1024;

export type BrandLockedAvatarPlacement = {
  canvasSize: number;
  left: number;
  top: number;
  width: number;
  height: number;
  transform: "transparent-trim-and-uniform-scale";
};

export async function assertTransparentCharacterAsset(bytes: Buffer, label: string): Promise<void> {
  const metadata = await sharp(bytes, { failOn: "error" }).metadata();
  if (!metadata.hasAlpha) {
    throw new Error(`${label} must be an approved transparent character cutout before it can be used for an avatar.`);
  }
  const stats = await sharp(bytes, { failOn: "error" }).stats();
  const alpha = stats.channels.at(-1);
  if (!alpha || alpha.min >= 255 || alpha.max <= 0) {
    throw new Error(`${label} must contain both visible character pixels and transparent space.`);
  }
}

export async function composeBrandLockedAvatar(input: {
  background: Buffer;
  foreground: Buffer;
  characterKind: AvatarCharacterKind;
  characterLabel: string;
}): Promise<{ bytes: Buffer; placement: BrandLockedAvatarPlacement }> {
  await assertTransparentCharacterAsset(input.foreground, input.characterLabel);

  const background = await sharp(input.background, { failOn: "error" })
    .rotate()
    .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "centre" })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();

  const foregroundLimit = input.characterKind === "peter"
    ? { width: 900, height: 980 }
    : { width: 880, height: 900 };
  const foreground = await sharp(input.foreground, { failOn: "error" })
    .rotate()
    .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 1 })
    .resize({
      width: foregroundLimit.width,
      height: foregroundLimit.height,
      fit: "inside",
      withoutEnlargement: false,
    })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer({ resolveWithObject: true });

  const left = Math.max(0, Math.floor((AVATAR_SIZE - foreground.info.width) / 2));
  const top = Math.max(8, AVATAR_SIZE - foreground.info.height - 14);
  const bytes = await sharp(background)
    .composite([{ input: foreground.data, left, top }])
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();

  return {
    bytes,
    placement: {
      canvasSize: AVATAR_SIZE,
      left,
      top,
      width: foreground.info.width,
      height: foreground.info.height,
      transform: "transparent-trim-and-uniform-scale",
    },
  };
}

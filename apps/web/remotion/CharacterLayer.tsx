// remotion/CharacterLayer.tsx
import {
  AbsoluteFill,
  Img,
  interpolate,
  staticFile,
  useCurrentFrame,
} from "remotion";
import { useMemo, useState } from "react";
import { getCharacter } from "@/config/characters";
import type { CharacterPresetId, StewieAssetVariantId } from "@/lib/types";

const ASSET_EXTENSIONS = ["png", "webp", "jpg", "jpeg"] as const;

function companyCharacterAssetCandidates(
  speaker: string,
  companyAssetFolder: string,
  globalImageFile: string,
  stewieAssetFile?: string,
): string[] {
  const companyCandidates = ASSET_EXTENSIONS.map(
    (extension) => `assets/${companyAssetFolder}/${speaker}.${extension}`,
  );
  const globalCandidate = `assets/${globalImageFile}`;
  if (speaker !== "stewie") {
    return Array.from(new Set([...companyCandidates, globalCandidate]));
  }

  return Array.from(new Set([
    `assets/${stewieAssetFile ?? globalImageFile}`,
    globalCandidate,
    ...companyCandidates,
    "assets/stewie.png",
  ]));
}

function stableMotionUnit(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0xffffffff;
}

/**
 * TikTok-safe character cutout. Springs in from below at segment start.
 * Reads the current frame *within the segment's <Sequence>*, so frame 0
 * here means "the first frame of this character's line".
 */
export const CharacterLayer: React.FC<{
  speaker: string;
  companyAssetFolder: string;
  characterPreset?: CharacterPresetId;
  stewieAssetVariant?: StewieAssetVariantId;
  stewieAssetFile?: string;
}> = ({
  speaker,
  companyAssetFolder,
  characterPreset = "peter-left-stewie-right",
  stewieAssetVariant = "stewie_clean",
  stewieAssetFile,
}) => {
  const frame = useCurrentFrame();
  const [assetCandidateState, setAssetCandidateState] = useState({ key: "", index: 0 });

  const character = getCharacter(speaker);
  const assetCandidates = useMemo(
    () => companyCharacterAssetCandidates(
      speaker,
      companyAssetFolder,
      character?.imageFile ?? "peter.jpg",
      stewieAssetFile,
    ),
    [character?.imageFile, companyAssetFolder, speaker, stewieAssetFile],
  );
  const assetKey = `${speaker}:${companyAssetFolder}:${character?.imageFile ?? ""}:${stewieAssetVariant}:${stewieAssetFile ?? ""}`;
  const assetCandidateIndex = assetCandidateState.key === assetKey ? assetCandidateState.index : 0;
  if (!character) {
    // Graceful fallback — shouldn't happen if the API validated the speaker.
    return null;
  }

  const isPeter = speaker === "peter";
  const baseScale = isPeter ? 0.98 : 0.84;
  const preset = characterPreset;
  const reactionCorner = preset === "reaction-corner";
  const activeSideLarge = preset === "active-side-large";
  const swapped = preset === "peter-right-stewie-left";
  const peterOnRight = activeSideLarge || swapped;
  const stewieOnRight = !peterOnRight;
  const onRight = isPeter ? peterOnRight : stewieOnRight;
  const mirrorTowardCenter = isPeter && onRight;
  const characterScale =
    baseScale *
    (reactionCorner ? 0.98 : activeSideLarge ? 1.08 : 1.02);
  const sideOffsetPx = reactionCorner
    ? 18
    : onRight
      ? isPeter ? 118 : 126
      : isPeter ? -4 : -18;
  const verticalOffsetPx = reactionCorner ? 540 : activeSideLarge ? 650 : 640;

  // Keep character motion subtle. Large per-line springs read as stutter
  // because this layer lives inside each dialogue <Sequence>.
  const enter = interpolate(frame, [0, 8], [0, 1], {
    extrapolateRight: "clamp",
  });
  const translateY = (1 - enter) * 28;
  const motionSeed = `${speaker}:${companyAssetFolder}:${preset}:${onRight ? "right" : "left"}`;
  const phaseX = stableMotionUnit(`${motionSeed}:x`) * Math.PI * 2;
  const phaseY = stableMotionUnit(`${motionSeed}:y`) * Math.PI * 2;
  const phaseDrift = stableMotionUnit(`${motionSeed}:drift`) * Math.PI * 2;
  const floatX =
    Math.sin(frame * (isPeter ? 0.041 : 0.052) + phaseX) * (isPeter ? 7 : 8.5) +
    Math.sin(frame * 0.017 + phaseDrift) * (isPeter ? 2.5 : 3);
  const floatY =
    Math.cos(frame * (isPeter ? 0.046 : 0.039) + phaseY) * (isPeter ? 5.5 : 7) +
    Math.sin(frame * 0.021 + phaseDrift) * (isPeter ? 2 : 2.5);
  const fadeIn = interpolate(frame, [0, 4], [0, 1], {
    extrapolateRight: "clamp",
  });
  const imagePath = assetCandidates[Math.min(assetCandidateIndex, assetCandidates.length - 1)];

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
      }}
    >
      <Img
        src={staticFile(imagePath)}
        onError={
          assetCandidateIndex >= assetCandidates.length - 1
            ? undefined
            : () => setAssetCandidateState({
                key: assetKey,
                index: Math.min(assetCandidateIndex + 1, assetCandidates.length - 1),
              })
        }
        delayRenderTimeoutInMilliseconds={120000}
        delayRenderRetries={2}
        style={{
          position: "absolute",
          ...(onRight ? { right: sideOffsetPx } : { left: sideOffsetPx }),
          bottom: verticalOffsetPx,
          maxHeight: reactionCorner
            ? isPeter ? "31%" : "33%"
            : isPeter ? "35%" : "36%",
          maxWidth: reactionCorner
            ? isPeter ? "40%" : "42%"
            : isPeter ? "54%" : "46%",
          objectFit: "contain",
          transform: `translate(${floatX}px, ${translateY + floatY}px) scaleX(${mirrorTowardCenter ? -1 : 1}) scale(${characterScale})`,
          transformOrigin: mirrorTowardCenter ? "bottom center" : onRight ? "bottom right" : "bottom left",
          opacity: fadeIn,
        }}
      />
    </AbsoluteFill>
  );
};

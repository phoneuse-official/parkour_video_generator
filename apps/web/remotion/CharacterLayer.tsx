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
import type { CharacterPresetId } from "@/lib/types";

function companyCharacterAssetCandidates(
  speaker: string,
  companyAssetFolder: string,
  globalImageFile: string,
): string[] {
  const companyCandidates = ["png", "webp", "jpg", "jpeg"].map(
    (extension) => `assets/${companyAssetFolder}/${speaker}.${extension}`,
  );
  return Array.from(new Set([...companyCandidates, `assets/${globalImageFile}`]));
}

const TEXT_PRESERVING_PETER_ASSET_PATTERN = /interviewcoder|levels|kled/i;

/**
 * Bottom-center character cutout. Springs in from below at segment start.
 * Reads the current frame *within the segment's <Sequence>*, so frame 0
 * here means "the first frame of this character's line".
 */
export const CharacterLayer: React.FC<{
  speaker: string;
  companyAssetFolder: string;
  characterPreset?: CharacterPresetId;
}> = ({ speaker, companyAssetFolder, characterPreset = "peter-left-stewie-right" }) => {
  const frame = useCurrentFrame();
  const [assetCandidateState, setAssetCandidateState] = useState({ key: "", index: 0 });

  const character = getCharacter(speaker);
  const assetCandidates = useMemo(
    () => companyCharacterAssetCandidates(speaker, companyAssetFolder, character?.imageFile ?? "peter.jpg"),
    [character?.imageFile, companyAssetFolder, speaker],
  );
  const assetKey = `${speaker}:${companyAssetFolder}:${character?.imageFile ?? ""}`;
  const assetCandidateIndex = assetCandidateState.key === assetKey ? assetCandidateState.index : 0;
  if (!character) {
    // Graceful fallback — shouldn't happen if the API validated the speaker.
    return null;
  }

  const isPeter = speaker === "peter";
  const baseScale = isPeter ? 0.98 : 0.84;
  const preset = characterPreset;
  const swapped = preset === "peter-right-stewie-left";
  const reactionCorner = preset === "reaction-corner";
  const activeSideLarge = preset === "active-side-large";
  const textPreservingPeterLayout = TEXT_PRESERVING_PETER_ASSET_PATTERN.test(
    `${companyAssetFolder} ${character?.imageFile ?? ""}`,
  );
  const peterOnRight = textPreservingPeterLayout ? false : swapped || activeSideLarge;
  const stewieOnRight = textPreservingPeterLayout ? true : !(swapped || activeSideLarge);
  const onRight = isPeter ? peterOnRight : stewieOnRight;
  const mirrorTowardCenter = onRight;
  const characterScale =
    baseScale *
    (reactionCorner ? 0.98 : activeSideLarge ? 1.08 : 1.02);
  const sideOffsetPx = reactionCorner ? 16 : activeSideLarge ? 18 : 22;
  const verticalOffsetPx = reactionCorner ? -12 : -18;

  // Keep character motion subtle. Large per-line springs read as stutter
  // because this layer lives inside each dialogue <Sequence>.
  const enter = interpolate(frame, [0, 8], [0, 1], {
    extrapolateRight: "clamp",
  });
  const translateY = (1 - enter) * 28;
  const idleBob = Math.sin(frame * 0.075) * (speaker === "peter" ? 2.5 : 2);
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
          transform: `translateY(${translateY + idleBob}px) scaleX(${mirrorTowardCenter ? -1 : 1}) scale(${characterScale})`,
          transformOrigin: onRight ? "bottom right" : "bottom left",
          opacity: fadeIn,
        }}
      />
    </AbsoluteFill>
  );
};

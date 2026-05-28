// remotion/CharacterLayer.tsx
import {
  AbsoluteFill,
  Img,
  interpolate,
  staticFile,
  useCurrentFrame,
} from "remotion";
import { useState } from "react";
import { getCharacter } from "@/config/characters";
import type { CharacterPresetId } from "@/lib/types";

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
  const [useBrowserAssetFallback, setUseBrowserAssetFallback] = useState(false);

  const character = getCharacter(speaker);
  if (!character) {
    // Graceful fallback — shouldn't happen if the API validated the speaker.
    return null;
  }

  const isPeter = speaker === "peter";
  const baseScale = isPeter ? 1.2 : 0.8;
  const preset = characterPreset;
  const swapped = preset === "peter-right-stewie-left";
  const reactionCorner = preset === "reaction-corner";
  const activeSideLarge = preset === "active-side-large";
  const peterOnRight = swapped || activeSideLarge;
  const stewieOnRight = !swapped;
  const onRight = isPeter ? peterOnRight : stewieOnRight;
  const characterScale =
    baseScale *
    (reactionCorner ? 0.78 : activeSideLarge ? 0.98 : 0.94);
  const sideOffsetPx = reactionCorner ? 34 : activeSideLarge ? 42 : 72;
  const verticalOffsetPx = reactionCorner ? 42 : 58;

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
  const imagePath =
    speaker === "peter"
      ? companyAssetFolder === "luel"
        ? `assets/${companyAssetFolder}/peter.png`
        : `assets/${companyAssetFolder}/peter.jpg`
      : `assets/${character.imageFile}`;
  const browserAssetPath = `/${imagePath}`;

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
      }}
    >
      <Img
        src={useBrowserAssetFallback ? browserAssetPath : staticFile(imagePath)}
        onError={
          useBrowserAssetFallback
            ? undefined
            : () => setUseBrowserAssetFallback(true)
        }
        delayRenderTimeoutInMilliseconds={120000}
        delayRenderRetries={2}
        style={{
          position: "absolute",
          ...(onRight ? { right: sideOffsetPx } : { left: sideOffsetPx }),
          bottom: verticalOffsetPx,
          maxHeight: reactionCorner
            ? isPeter ? "28%" : "32%"
            : isPeter ? "36%" : "42%",
          maxWidth: reactionCorner
            ? isPeter ? "30%" : "34%"
            : isPeter ? "38%" : "44%",
          objectFit: "contain",
          transform: `translateY(${translateY + idleBob}px) scale(${characterScale})`,
          transformOrigin: onRight ? "bottom right" : "bottom left",
          opacity: fadeIn,
        }}
      />
    </AbsoluteFill>
  );
};

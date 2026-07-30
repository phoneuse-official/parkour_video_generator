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
const COMPANY_CHARACTER_OVERRIDE_FOLDERS = new Set([
  "interviewcoder",
  "luel",
  "codewisp",
  "cluely",
  "dapital",
]);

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
    if (!COMPANY_CHARACTER_OVERRIDE_FOLDERS.has(companyAssetFolder)) {
      return [globalCandidate];
    }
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
  assetBaseUrl?: string;
  /** PARKOURFORGE_DIVERSIFY_OPENING: extra per-video term (the visualStyle
   * creativeFingerprint) mixed into the float-motion seed so identical
   * speaker/preset setups no longer share frame-0 float phases. Undefined
   * (flag off) keeps the legacy seed byte-identical. */
  motionFingerprint?: string;
}> = ({
  speaker,
  companyAssetFolder,
  characterPreset = "peter-left-stewie-right",
  stewieAssetVariant = "stewie_clean",
  stewieAssetFile,
  assetBaseUrl,
  motionFingerprint,
}) => {
  const frame = useCurrentFrame();
  const [assetCandidateState, setAssetCandidateState] = useState({ key: "", index: 0 });
  // Transient blob/fetch races on a busy server must retry the same asset
  // instead of falling through to Remotion's cancelRender (which kills the
  // whole render); remounting the Img via the key forces a refetch.
  const [imgRetryNonce, setImgRetryNonce] = useState(0);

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
  const baseScale = isPeter ? 0.82 : 0.68;
  const preset = characterPreset;
  const reactionCorner = preset === "reaction-corner";
  const activeSideLarge = preset === "active-side-large";
  const swapped = preset === "peter-right-stewie-left";
  const peterOnRight = activeSideLarge || swapped;
  const stewieOnRight = !peterOnRight;
  const onRight = isPeter ? peterOnRight : stewieOnRight;
  const mirrorTowardCenter = isPeter && onRight;
  // Branded companies show large, foregrounded characters (operator wants the
  // brand's Peter/Stewie prominent, not the small default cutout size).
  const brandedLarge = companyAssetFolder === "dapital" || companyAssetFolder === "cluely";
  const scaleBoost = brandedLarge ? 1.35 : 1;
  const characterScale =
    baseScale *
    (reactionCorner ? 0.94 : activeSideLarge ? 1.02 : 0.96) *
    scaleBoost;
  const sideOffsetPx = reactionCorner
    ? 18
    : onRight
      ? isPeter ? 74 : 82
      : isPeter ? -22 : -8;
  // The cluely Peter cutout is waist-up (the official art ends at the belt);
  // anchored like a full-body character its belt/buckle sits in-frame and
  // reads as "no pants". Push it below the bottom edge so only the torso
  // shows, cleanly cropped like dapital's full-body Peter.
  const waistUpPeter = isPeter && companyAssetFolder === "cluely" && !reactionCorner;
  const verticalOffsetPx = reactionCorner
    ? 138
    : waistUpPeter
      ? -70
      : activeSideLarge ? 102 : 92;

  // Keep character motion subtle. Large per-line springs read as stutter
  // because this layer lives inside each dialogue <Sequence>.
  const enter = interpolate(frame, [0, 8], [0, 1], {
    extrapolateRight: "clamp",
  });
  const translateY = (1 - enter) * 28;
  const motionSeed = `${speaker}:${companyAssetFolder}:${preset}:${onRight ? "right" : "left"}${motionFingerprint ? `:${motionFingerprint}` : ""}`;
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
  const imageSrc = assetBaseUrl
    ? new URL(`/${imagePath}`, assetBaseUrl).toString()
    : staticFile(imagePath);

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        zIndex: 30,
      }}
      >
      <Img
        key={`${imageSrc}:${imgRetryNonce}`}
        src={imageSrc}
        onError={
          assetCandidateIndex >= assetCandidates.length - 1
            ? () => setImgRetryNonce((nonce) => (nonce < 6 ? nonce + 1 : nonce))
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
            ? brandedLarge
              ? isPeter ? "34%" : "33%"
              : isPeter ? "27%" : "28%"
            : brandedLarge ? isPeter ? "42%" : "36%" : isPeter ? "28%" : "27%",
          maxWidth: reactionCorner
            ? brandedLarge
              ? isPeter ? "44%" : "42%"
              : isPeter ? "34%" : "35%"
            : brandedLarge ? isPeter ? "56%" : "45%" : isPeter ? "42%" : "36%",
          objectFit: "contain",
          transform: `translate(${floatX}px, ${translateY + floatY}px) scaleX(${mirrorTowardCenter ? -1 : 1}) scale(${characterScale})`,
          transformOrigin: mirrorTowardCenter ? "bottom center" : onRight ? "bottom right" : "bottom left",
          opacity: fadeIn,
        }}
      />
    </AbsoluteFill>
  );
};

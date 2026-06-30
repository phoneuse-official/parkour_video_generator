// remotion/MainComposition.tsx
import { AbsoluteFill, Img, interpolate, Sequence, staticFile, useCurrentFrame } from "remotion";
import type { MainCompositionInputProps } from "@/lib/types";
import { SEGMENT_OVERLAP_FRAMES } from "@/lib/audioTiming";
import {
  OPENING_FRAME_ASSET_PATH,
  OPENING_FRAME_DURATION_FRAMES,
} from "@/lib/openingFrame";
import { BackgroundLayer } from "./BackgroundLayer";
import { AudioLayer } from "./AudioLayer";
import { CharacterLayer } from "./CharacterLayer";
import { BRollLayer } from "./BRollLayer";
import { CaptionLayer } from "./CaptionLayer";
import { SfxLayer } from "./SfxLayer";

const DapitalBrandLayer: React.FC = () => {
  const frame = useCurrentFrame();
  const intro = interpolate(frame, [0, 8, 24], [0, 1, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const flash = interpolate(frame, [0, 4, 12], [0.72, 0.2, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const scanOpacity = interpolate(frame, [0, 18, 42], [0.5, 0.24, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const pillScale = interpolate(frame, [0, 7, 14], [0.82, 1.08, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const shock = interpolate(frame, [0, 18, 36], [0.8, 1.2, 1.8], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const shockOpacity = interpolate(frame, [0, 16, 36], [0.42, 0.22, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ pointerEvents: "none", zIndex: 920 }}>
      <AbsoluteFill
        style={{
          opacity: flash,
          background: "white",
          mixBlendMode: "screen",
        }}
      />
      <AbsoluteFill
        style={{
          opacity: scanOpacity,
          background:
            "repeating-linear-gradient(180deg, rgba(255,255,255,0.18) 0px, rgba(255,255,255,0.18) 2px, transparent 2px, transparent 9px)",
          mixBlendMode: "screen",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: 178,
          width: 520,
          height: 520,
          borderRadius: 999,
          border: "8px solid rgba(52, 211, 153, 0.58)",
          opacity: shockOpacity,
          transform: `translate(-50%, -50%) scale(${shock})`,
          boxShadow: "0 0 60px rgba(52, 211, 153, 0.34)",
        }}
      />
      <div
        style={{
          position: "absolute",
          top: 30,
          right: 30,
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "14px 22px",
          borderRadius: 999,
          background: "rgba(2, 6, 23, 0.74)",
          border: "2px solid rgba(52, 211, 153, 0.78)",
          boxShadow: "0 12px 34px rgba(0, 0, 0, 0.36), 0 0 24px rgba(52, 211, 153, 0.22)",
          opacity: intro,
          transform: `scale(${pillScale})`,
          transformOrigin: "top right",
        }}
      >
        <span
          style={{
            width: 20,
            height: 20,
            borderRadius: 999,
            background: "linear-gradient(135deg, #34D399, #FACC15)",
            boxShadow: "0 0 18px rgba(52, 211, 153, 0.62)",
          }}
        />
        <span
          style={{
            color: "white",
            fontFamily: '"Arial Black", "Helvetica Neue", sans-serif',
            fontSize: 34,
            lineHeight: 1,
            letterSpacing: 0,
            textShadow: "0 2px 8px rgba(0, 0, 0, 0.5)",
          }}
        >
          Dapital
        </span>
      </div>
    </AbsoluteFill>
  );
};

export const MainComposition: React.FC<MainCompositionInputProps> = ({
  background,
  assetBaseUrl,
  disableAudio,
  disableSfx,
  companyId,
  companyAssetFolder,
  visualStyle,
  segments,
}) => {
  const placedSegments = segments.map((seg, index) => ({
    ...seg,
    from: segments
      .slice(0, index)
      .reduce(
        (sum, current) => sum + current.durationInFrames - SEGMENT_OVERLAP_FRAMES,
        0,
      ),
  }));

  const transitionFrames = placedSegments
    .filter((_, i) => i > 0 && placedSegments[i].speaker !== placedSegments[i - 1].speaker)
    .map((seg) => seg.from);

  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      {/* Full-composition background (plays once across the whole video). */}
      <BackgroundLayer background={background ?? null} visualStyle={visualStyle} />
      {/* Speaker-transition SFX — one pop per character switch, composition-scoped. */}
      {disableAudio || disableSfx ? null : <SfxLayer transitionFrames={transitionFrames} assetBaseUrl={assetBaseUrl} />}
      {companyId === "dapital" ? <DapitalBrandLayer /> : null}

      {/* Per-segment layers wrapped in <Sequence>. */}
      {placedSegments.map((seg, i) => (
        <Sequence
          key={i}
          from={seg.from}
          durationInFrames={seg.durationInFrames}
          name={`seg-${i}-${seg.speaker}`}
        >
          {disableAudio ? null : (
            <AudioLayer
              audioUrl={seg.audioUrl}
              durationInFrames={seg.durationInFrames}
              playbackRate={seg.audioPlaybackRate}
            />
          )}
          {(seg.brolls?.length ? seg.brolls : seg.broll ? [seg.broll] : []).map((broll, brollIndex) => (
            <BRollLayer
              key={`${seg.id}-broll-${brollIndex}`}
              broll={broll}
              visualStyle={visualStyle}
            />
          ))}
          <CharacterLayer
            speaker={seg.speaker}
            companyAssetFolder={companyAssetFolder}
            characterPreset={visualStyle?.characterPreset}
            stewieAssetVariant={visualStyle?.stewieAssetVariant}
            stewieAssetFile={visualStyle?.stewieAssetFile}
            assetBaseUrl={assetBaseUrl}
          />
          <CaptionLayer groups={seg.captionGroups} />
        </Sequence>
      ))}

      <Sequence
        from={0}
        durationInFrames={OPENING_FRAME_DURATION_FRAMES}
        name="opening-frame"
      >
        <AbsoluteFill style={{ zIndex: 1000, backgroundColor: "black", overflow: "hidden" }}>
          <Img
            src={assetBaseUrl ? new URL(`/${OPENING_FRAME_ASSET_PATH}`, assetBaseUrl).toString() : staticFile(OPENING_FRAME_ASSET_PATH)}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "cover",
              filter: "blur(28px) brightness(0.72) saturate(1.05)",
              transform: "scale(1.08)",
            }}
          />
          <Img
            src={assetBaseUrl ? new URL(`/${OPENING_FRAME_ASSET_PATH}`, assetBaseUrl).toString() : staticFile(OPENING_FRAME_ASSET_PATH)}
            style={{
              position: "absolute",
              left: 0,
              top: "50%",
              width: "100%",
              height: "auto",
              transform: "translateY(-50%)",
            }}
          />
        </AbsoluteFill>
      </Sequence>
    </AbsoluteFill>
  );
};

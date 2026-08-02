// remotion/MainComposition.tsx
import { AbsoluteFill, interpolate, Sequence, staticFile, useCurrentFrame } from "remotion";
import type { MainCompositionInputProps } from "@/lib/types";
import { SEGMENT_OVERLAP_FRAMES } from "@/lib/audioTiming";
import { narrationGainForText } from "@/lib/ctaAudio";
import {
  OPENING_FRAME_DURATION_FRAMES,
} from "@/lib/openingFrame";
import { BackgroundLayer } from "./BackgroundLayer";
import { ResilientImg } from "./ResilientImg";
import { AudioLayer } from "./AudioLayer";
import { CharacterLayer } from "./CharacterLayer";
import { BRollLayer } from "./BRollLayer";
import { CaptionLayer } from "./CaptionLayer";
import { SfxLayer } from "./SfxLayer";
import { MusicBedLayer } from "./MusicBedLayer";
import {
  characterAssetFolderForLine,
  resolveContentOnlyPresentation,
} from "@/lib/contentOnlyPresentation";

const DapitalBrandLayer: React.FC<{ assetBaseUrl?: string }> = ({ assetBaseUrl }) => {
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
          justifyContent: "center",
          padding: "12px 20px",
          borderRadius: 999,
          background: "rgba(2, 6, 23, 0.74)",
          border: "2px solid rgba(52, 211, 153, 0.78)",
          boxShadow: "0 12px 34px rgba(0, 0, 0, 0.36), 0 0 24px rgba(52, 211, 153, 0.22)",
          opacity: intro,
          transform: `scale(${pillScale})`,
          transformOrigin: "top right",
        }}
      >
        <ResilientImg
          src={
            assetBaseUrl
              ? new URL("/assets/dapital/Logo_Light.png", assetBaseUrl).toString()
              : staticFile("assets/dapital/Logo_Light.png")
          }
          style={{
            width: 210,
            height: "auto",
            display: "block",
          }}
        />
      </div>
    </AbsoluteFill>
  );
};

export const MainComposition: React.FC<MainCompositionInputProps> = ({
  background,
  qaNeutralBackground,
  assetBaseUrl,
  disableAudio,
  disableSfx,
  companyId,
  companyAssetFolder,
  openingFrameFile,
  authoritativeQualityContract,
  diversifyOpening,
  visualStyle,
  musicBed,
  sfxEvents,
  segments,
  spanningBrolls,
}) => {
  const firstOfficialLineNumber = authoritativeQualityContract?.contract.lines.find(
    (line) => line.expectation === "official_product" || line.expectation === "cta",
  )?.lineNumber;
  const brandPresentation = resolveContentOnlyPresentation({
    companyId,
    companyAssetFolder,
    openingFrameFile,
    integrationStyle: authoritativeQualityContract?.contract.integrationStyle,
    firstOfficialLineNumber,
  });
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
  const brandStartFrame = brandPresentation.brandStartLineNumber === undefined
    ? 0
    : placedSegments.find(
      (segment) => segment.lineNumber >= brandPresentation.brandStartLineNumber!,
    )?.from;

  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      {/* Full-composition background (plays once across the whole video). */}
      <BackgroundLayer background={background ?? null} visualStyle={visualStyle} neutral={qaNeutralBackground} />
      {disableAudio ? null : <MusicBedLayer musicBed={musicBed} assetBaseUrl={assetBaseUrl} />}
      {/* Event SFX are preferred; speaker-transition pops remain a fallback for legacy props. */}
      {disableAudio || disableSfx ? null : (
        <SfxLayer
          events={sfxEvents}
          transitionFrames={transitionFrames}
          assetBaseUrl={assetBaseUrl}
        />
      )}
      {brandPresentation.showDapitalBrandLayer && brandStartFrame !== undefined ? (
        <Sequence from={brandStartFrame} name="dapital-brand-entry">
          <DapitalBrandLayer assetBaseUrl={assetBaseUrl} />
        </Sequence>
      ) : null}

      {/* Spanning b-roll track: absolute-framed clips that hold across two
          lines. Rendered before the per-segment sequences so the characters
          and captions of those lines still composite on top. */}
      {(spanningBrolls ?? []).map((broll, spanIndex) => (
        <BRollLayer
          key={`span-broll-${spanIndex}`}
          broll={broll}
          visualStyle={visualStyle}
        />
      ))}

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
              volumeGain={narrationGainForText(seg.text)}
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
            companyAssetFolder={characterAssetFolderForLine(brandPresentation, seg.lineNumber)}
            characterPreset={visualStyle?.characterPreset}
            stewieAssetVariant={visualStyle?.stewieAssetVariant}
            stewieAssetFile={visualStyle?.stewieAssetFile}
            assetBaseUrl={assetBaseUrl}
            motionFingerprint={diversifyOpening ? visualStyle?.creativeFingerprint : undefined}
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
          <ResilientImg
            src={assetBaseUrl ? new URL(`/${brandPresentation.openingFramePath}`, assetBaseUrl).toString() : staticFile(brandPresentation.openingFramePath)}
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
          <ResilientImg
            src={assetBaseUrl ? new URL(`/${brandPresentation.openingFramePath}`, assetBaseUrl).toString() : staticFile(brandPresentation.openingFramePath)}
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

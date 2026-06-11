// remotion/MainComposition.tsx
import { AbsoluteFill, Img, Sequence, staticFile } from "remotion";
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

export const MainComposition: React.FC<MainCompositionInputProps> = ({
  background,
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
      <SfxLayer transitionFrames={transitionFrames} />

      {/* Per-segment layers wrapped in <Sequence>. */}
      {placedSegments.map((seg, i) => (
        <Sequence
          key={i}
          from={seg.from}
          durationInFrames={seg.durationInFrames}
          name={`seg-${i}-${seg.speaker}`}
        >
          <AudioLayer
            audioUrl={seg.audioUrl}
            durationInFrames={seg.durationInFrames}
          />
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
            src={staticFile(OPENING_FRAME_ASSET_PATH)}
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
            src={staticFile(OPENING_FRAME_ASSET_PATH)}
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

import { AbsoluteFill, Audio, Sequence, staticFile } from "remotion";

const SFX_VOLUME = 0.15;
const SFX_ENABLED = true;

export const SfxLayer: React.FC<{
  transitionFrames: number[];
  assetBaseUrl?: string;
}> = ({ transitionFrames, assetBaseUrl }) => {
  if (!SFX_ENABLED || transitionFrames.length === 0) return null;
  const src = assetBaseUrl
    ? new URL("/assets/sfx/transition-pop.mp3", assetBaseUrl).toString()
    : staticFile("assets/sfx/transition-pop.mp3");

  return (
    <AbsoluteFill>
      {transitionFrames.map((frame) => (
        <Sequence key={`sfx-transition-${frame}`} from={frame} layout="none">
          <Audio
            src={src}
            volume={SFX_VOLUME}
            startFrom={0}
          />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};

import { AbsoluteFill, Audio, Sequence, staticFile } from "remotion";

const SFX_VOLUME = 0.15;
const SFX_ENABLED = true;

export const SfxLayer: React.FC<{ transitionFrames: number[] }> = ({ transitionFrames }) => {
  if (!SFX_ENABLED || transitionFrames.length === 0) return null;

  return (
    <AbsoluteFill>
      {transitionFrames.map((frame) => (
        <Sequence key={`sfx-transition-${frame}`} from={frame} layout="none">
          <Audio
            src={staticFile("assets/sfx/transition-pop.mp3")}
            volume={SFX_VOLUME}
            startFrom={0}
          />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};

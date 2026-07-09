// remotion/AudioLayer.tsx
import { Audio, interpolate, staticFile, useCurrentFrame } from "remotion";
import { AUDIO_FADE_FRAMES } from "@/lib/audioTiming";

/**
 * Plays one segment's generated voice audio. Rendered inside a per-segment
 * <Sequence>, which time-aligns it to the segment's start frame automatically.
 */
export const AudioLayer: React.FC<{
  audioUrl: string;
  durationInFrames: number;
  playbackRate?: number;
  volumeGain?: number;
}> = ({ audioUrl, durationInFrames, playbackRate = 1, volumeGain = 1 }) => {
  // audioUrl starts with "/generated/..." and Remotion staticFile expects
  // a root-relative asset path, so strip the leading slash.
  const frame = useCurrentFrame();
  const src = audioUrl.startsWith("/") ? audioUrl.slice(1) : audioUrl;
  const audioSrc = /^https?:\/\//i.test(src) ? src : staticFile(src);
  const fadeIn = interpolate(frame, [0, AUDIO_FADE_FRAMES], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const fadeOut = interpolate(
    frame,
    [Math.max(0, durationInFrames - AUDIO_FADE_FRAMES), durationInFrames],
    [1, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    },
  );

  return <Audio src={audioSrc} playbackRate={playbackRate} volume={Math.min(1.35, Math.min(fadeIn, fadeOut) * 1.16 * volumeGain)} />;
};

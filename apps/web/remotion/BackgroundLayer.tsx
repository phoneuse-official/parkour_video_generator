import {
  AbsoluteFill,
  OffthreadVideo,
  Sequence,
  staticFile,
  useVideoConfig,
} from "remotion";
import { isRemoteBackgroundPath } from "@/lib/backgroundCacheFallback";
import type { CreativeVisualStyle, SelectedBackgroundVideo } from "@/lib/types";

/**
 * Full-composition background. New generated props use an OffthreadVideo slice
 * from the remote Supabase bucket; legacy props fall back to the old looping
 * background.mp4 behavior bundled in /public.
 */
export const BackgroundLayer: React.FC<{
  background: SelectedBackgroundVideo | null;
  visualStyle?: CreativeVisualStyle;
  /** QA-gate render variant: flat neutral fill instead of gameplay, so the
   * video-understanding gate never misattributes background action to the
   * overlay panels (prompt-only exemptions failed four times). */
  neutral?: boolean;
}> = ({ background, visualStyle, neutral }) => {
  const { fps } = useVideoConfig();
  if (neutral) {
    return <AbsoluteFill style={{ backgroundColor: "#14161c" }} />;
  }
  const filter =
    visualStyle?.captionPalette === "mint-white"
      ? "brightness(1.13) contrast(1.06) saturate(1.18)"
      : visualStyle?.captionPalette === "sky-gold"
        ? "brightness(1.12) contrast(1.06) saturate(1.17)"
        : visualStyle?.captionPalette === "pink-lemon"
          ? "brightness(1.12) contrast(1.06) saturate(1.17)"
          : "brightness(1.12) contrast(1.06) saturate(1.18)";
  const mediaStyle = {
    width: "100%",
    height: "100%",
    objectFit: "cover" as const,
    filter,
    transform: "scale(1.01)",
  };

  const fallback = (
    <AbsoluteFill>
      {/* OffthreadVideo (not Video): the browser-driven <Video> element flickers
          frame-to-frame during rendering; OffthreadVideo decodes deterministically. */}
      <OffthreadVideo
        src={staticFile("assets/background.mp4")}
        muted
        delayRenderTimeoutInMilliseconds={180000}
        delayRenderRetries={2}
        style={mediaStyle}
      />
      <BackgroundScrim />
    </AbsoluteFill>
  );

  if (!background) {
    return fallback;
  }

  const sourceForPath = (path: string): string => {
    if (isRemoteBackgroundPath(path)) {
      return path;
    }
    return staticFile(path.replace(/^\/+/, ""));
  };
  const videoForClip = (clip: {
    id: string;
    path: string;
    startSec: number;
    durationSec?: number;
  }) => (
    <OffthreadVideo
      src={sourceForPath(clip.path)}
      startFrom={Math.round(clip.startSec * fps)}
      muted
      delayRenderTimeoutInMilliseconds={180000}
      delayRenderRetries={2}
      style={mediaStyle}
    />
  );
  const clips = background.clips?.length ? background.clips : [];

  if (clips.length === 0) {
    return (
      <AbsoluteFill>
        {videoForClip(background)}
        <BackgroundScrim />
      </AbsoluteFill>
    );
  }

  let cursorFrames = 0;

  return (
    <AbsoluteFill>
      {clips.map((clip, index) => {
        const from = cursorFrames;
        const durationInFrames = Math.max(1, Math.round(clip.durationSec * fps));
        cursorFrames += durationInFrames;

        return (
          <Sequence
            key={`${clip.id}-${index}`}
            from={from}
            durationInFrames={durationInFrames}
          >
            {videoForClip(clip)}
          </Sequence>
        );
      })}
      <BackgroundScrim />
    </AbsoluteFill>
  );
};

const BackgroundScrim: React.FC = () => (
  <AbsoluteFill
    style={{
      background:
        "linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.03) 52%, rgba(0,0,0,0.1) 100%)",
    }}
  />
);

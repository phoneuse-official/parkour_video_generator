import {
  AbsoluteFill,
  OffthreadVideo,
  staticFile,
  useVideoConfig,
} from "remotion";
import { getBackgroundPublicUrl } from "@/config/backgroundVideos";
import type { CreativeVisualStyle, SelectedBackgroundVideo } from "@/lib/types";

/**
 * Full-composition background. New generated props use an OffthreadVideo slice
 * from the remote Supabase bucket; legacy props fall back to the old looping
 * background.mp4 behavior bundled in /public.
 */
export const BackgroundLayer: React.FC<{
  background: SelectedBackgroundVideo | null;
  visualStyle?: CreativeVisualStyle;
}> = ({ background, visualStyle }) => {
  const { fps } = useVideoConfig();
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

  const remoteSrc = background.path.startsWith("/generated/")
    ? staticFile(background.path.replace(/^\/+/, ""))
    : getBackgroundPublicUrl(background.path);

  if (!remoteSrc) {
    return fallback;
  }

  return (
    <AbsoluteFill>
      <OffthreadVideo
        src={remoteSrc}
        startFrom={Math.round(background.startSec * fps)}
        muted
        delayRenderTimeoutInMilliseconds={180000}
        delayRenderRetries={2}
        style={mediaStyle}
      />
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

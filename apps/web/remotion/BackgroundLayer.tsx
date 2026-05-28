import {
  AbsoluteFill,
  OffthreadVideo,
  Video,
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
      ? "blur(2px) brightness(0.76) saturate(1.08)"
      : visualStyle?.captionPalette === "sky-gold"
        ? "blur(2px) brightness(0.78) saturate(1.02) hue-rotate(5deg)"
        : visualStyle?.captionPalette === "pink-lemon"
          ? "blur(2px) brightness(0.74) saturate(0.98) hue-rotate(-5deg)"
          : "blur(2px) brightness(0.8)";
  const mediaStyle = {
    width: "100%",
    height: "100%",
    objectFit: "cover" as const,
    filter,
    transform: "scale(1.06)",
  };

  const fallback = (
    <AbsoluteFill>
      <Video
        src={staticFile("assets/background.mp4")}
        muted
        loop
        delayRenderTimeoutInMilliseconds={180000}
        delayRenderRetries={2}
        style={mediaStyle}
      />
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
    </AbsoluteFill>
  );
};

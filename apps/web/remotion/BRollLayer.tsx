import {
  AbsoluteFill,
  Img,
  interpolate,
  OffthreadVideo,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { Gif } from "@remotion/gif";
import type { CreativeVisualStyle, FrameBroll } from "@/lib/types";

type CardBrollPayload = {
  kind: "data_card" | "source_receipt" | "playbook_card" | "reaction_card";
  eyebrow: string;
  title: string;
  lines: string[];
};

function parseCardBroll(url: string): CardBrollPayload | null {
  if (!url.startsWith("card://")) {
    return null;
  }
  try {
    const raw = url.slice("card://".length);
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const parsed = JSON.parse(json) as Partial<CardBrollPayload>;
    if (
      typeof parsed.title === "string" &&
      Array.isArray(parsed.lines) &&
      parsed.lines.every((line) => typeof line === "string")
    ) {
      return {
        kind:
          parsed.kind === "source_receipt" || parsed.kind === "playbook_card" || parsed.kind === "reaction_card"
            ? parsed.kind
            : "data_card",
        eyebrow: typeof parsed.eyebrow === "string" ? parsed.eyebrow : "INTERVIEW PETER",
        title: parsed.title,
        lines: parsed.lines.slice(0, 4),
      };
    }
  } catch {
  }
  return null;
}

/**
 * Top-half B-roll image popup. It only renders during the configured
 * sub-window inside the current segment.
 */
export const BRollLayer: React.FC<{ broll: FrameBroll; visualStyle?: CreativeVisualStyle }> = ({
  broll,
  visualStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  if (frame < broll.startFrame || frame >= broll.endFrame) {
    return null;
  }
  if (broll.url.startsWith("card://")) {
    return null;
  }

  const localFrame = frame - broll.startFrame;
  const enter = spring({
    frame: localFrame,
    fps,
    config: { damping: 10, stiffness: 200, mass: 0.5 },
  });
  const introScale = 0.92 + enter * 0.08;
  const progress = interpolate(
    localFrame,
    [0, Math.max(1, broll.endFrame - broll.startFrame)],
    [0, 1],
    { extrapolateRight: "clamp" },
  );
  const kenBurnsScale = 1 + progress * 0.035;
  const translateX = progress * 6;
  const outroOpacity = interpolate(
    localFrame,
    [Math.max(0, broll.endFrame - broll.startFrame - 4), Math.max(1, broll.endFrame - broll.startFrame)],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const scale = introScale;
  const brollStyle = visualStyle?.brollStyle ?? "mixed-fast";
  const motionPreset = visualStyle?.motionPreset ?? "subtle-zoom";
  const impactShake =
    localFrame < 10 && (cardLikeUrl(broll.url) || motionPreset === "pop-shake")
      ? Math.sin(localFrame * 1.7) * interpolate(localFrame, [0, 10], [motionPreset === "pop-shake" ? 8 : 5, 0], {
          extrapolateRight: "clamp",
        })
      : 0;

  const card = parseCardBroll(broll.url);
  const src = broll.url.startsWith("/") ? broll.url.slice(1) : broll.url;
  const isLocalReactionAsset = /(^|\/)assets\/reactions\//.test(broll.url);
  const isScreenshot =
    Boolean(card) ||
    (broll.source === "manual" && !isLocalReactionAsset) ||
    /\b(screenshot|website|dashboard|github|repo|chart|pricing|app|ui)\b/i.test(
      `${broll.title ?? ""} ${broll.query ?? ""}`,
    );

  const mediaStyle = {
    width: "100%",
    height: "100%",
    objectFit: (isScreenshot ? "contain" : "cover") as "contain" | "cover",
    borderRadius: 14,
    transform: isScreenshot ? undefined : `translateX(${translateX}px) scale(${kenBurnsScale})`,
  };
  const frameConfig =
    brollStyle === "editorial-real"
      ? {
          width: "86%",
          height: "40%",
          paddingTop: 86,
          border: "3px solid rgba(255,255,255,0.34)",
          background: "rgba(6, 8, 12, 0.88)",
          radius: 12,
          rotate: -0.4,
        }
      : brollStyle === "familyguy-cartoon"
        ? {
            width: "84%",
            height: "41%",
            paddingTop: 70,
            border: "5px solid rgba(250, 204, 21, 0.88)",
            background: "rgba(10, 12, 16, 0.86)",
            radius: 22,
            rotate: 0.8,
          }
        : brollStyle === "meme-reaction"
          ? {
              width: "82%",
              height: "38%",
              paddingTop: 92,
              border: "5px solid rgba(251, 113, 133, 0.82)",
              background: "rgba(10, 8, 14, 0.84)",
              radius: 26,
              rotate: Math.sin(localFrame * 0.12) * 1.2,
            }
          : brollStyle === "data-heavy"
            ? {
                width: "90%",
                height: "39%",
                paddingTop: 72,
                border: "4px solid rgba(52, 211, 153, 0.82)",
                background: "rgba(3, 14, 12, 0.9)",
                radius: 14,
                rotate: 0,
              }
            : {
                width: "88%",
                height: "42%",
                paddingTop: 70,
                border: "4px solid rgba(255, 215, 0, 0.78)",
                background: "rgba(8, 8, 10, 0.88)",
                radius: 18,
                rotate: Math.sin(localFrame * 0.08) * 0.5,
              };

  const renderMedia = () => {
    if (card) {
      const accent =
        card.kind === "source_receipt"
          ? "#60A5FA"
          : card.kind === "playbook_card"
            ? "#34D399"
            : card.kind === "reaction_card"
              ? "#FB7185"
              : "#FACC15";
      const isData = card.kind === "data_card";
      const leadNumber = card.lines.join(" ").match(/\b\d+(?:\.\d+)?(?:\s*(?:thousand|million|billion|percent|dollars))?\b/i)?.[0];
      const secondaryNumber = card.lines
        .join(" ")
        .match(/\b\d+(?:\.\d+)?(?:\s*(?:thousand|million|billion|percent|dollars))?\b/gi)
        ?.find((value) => value !== leadNumber);
      return (
        <div
          style={{
            width: "100%",
            height: "100%",
            background:
              card.kind === "source_receipt"
                ? "linear-gradient(135deg, rgba(5,18,14,0.98), rgba(16,33,30,0.96))"
                : card.kind === "playbook_card"
                  ? "linear-gradient(135deg, rgba(4,18,12,0.98), rgba(10,40,28,0.95))"
                  : card.kind === "reaction_card"
                    ? "radial-gradient(circle at 22% 18%, rgba(251,113,133,0.35), transparent 34%), radial-gradient(circle at 80% 76%, rgba(250,204,21,0.22), transparent 32%), linear-gradient(135deg, rgba(28,5,18,0.98), rgba(57,10,28,0.96))"
                    : "radial-gradient(circle at 30% 20%, rgba(250,204,21,0.2), transparent 36%), linear-gradient(135deg, rgba(20,13,0,0.98), rgba(40,12,12,0.96))",
            border: `5px solid ${accent}`,
            boxShadow: `0 18px 42px rgba(0,0,0,0.45), 0 0 34px ${accent}55`,
            borderRadius: 14,
            padding: isData ? 24 : 30,
            display: "flex",
            flexDirection: "column",
            justifyContent: isData ? "space-between" : "center",
            gap: isData ? 8 : 15,
          }}
        >
          {card.kind === "source_receipt" ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                height: 34,
                borderRadius: 10,
                background: "rgba(255,255,255,0.08)",
                padding: "0 12px",
                color: "#D1D5DB",
                fontFamily: '"Arial Black", "Helvetica Neue", sans-serif',
                fontSize: 15,
                letterSpacing: 1.5,
                textTransform: "uppercase",
              }}
            >
              <span style={{ width: 10, height: 10, borderRadius: 999, background: "#EF4444" }} />
              <span style={{ width: 10, height: 10, borderRadius: 999, background: "#FACC15" }} />
              <span style={{ width: 10, height: 10, borderRadius: 999, background: "#22C55E" }} />
              <span style={{ marginLeft: 8, opacity: 0.7 }}>verified source</span>
            </div>
          ) : null}
          <div
            style={{
              color: accent,
              fontFamily: '"Arial Black", "Helvetica Neue", sans-serif',
              fontSize: 22,
              letterSpacing: 6,
              fontWeight: 900,
            }}
          >
            {card.eyebrow}
          </div>
          {isData && leadNumber ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: secondaryNumber ? "1fr auto 1fr" : "1fr",
                alignItems: "center",
                gap: 12,
              }}
            >
              <div
                style={{
                color: "#FFFFFF",
                fontFamily: '"Impact", "Arial Black", sans-serif',
                fontSize: leadNumber.length > 12 ? 76 : 96,
                lineHeight: 0.84,
                letterSpacing: 1,
                textTransform: "uppercase",
                WebkitTextStroke: "4px black",
                textShadow: `0 0 24px ${accent}`,
              }}
            >
              {leadNumber}
              </div>
              {secondaryNumber ? (
                <>
                  <div
                    style={{
                      color: "#EF4444",
                      fontFamily: '"Impact", "Arial Black", sans-serif',
                      fontSize: 54,
                      WebkitTextStroke: "3px black",
                      transform: `rotate(${Math.sin(localFrame * 0.5) * 5}deg)`,
                    }}
                  >
                    VS
                  </div>
                  <div
                    style={{
                      color: "#34D399",
                      fontFamily: '"Impact", "Arial Black", sans-serif',
                      fontSize: secondaryNumber.length > 12 ? 62 : 76,
                      lineHeight: 0.84,
                      textTransform: "uppercase",
                      WebkitTextStroke: "4px black",
                      textShadow: "0 0 24px rgba(52,211,153,0.65)",
                    }}
                  >
                    {secondaryNumber}
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
          <div
            style={{
              color: "#FFFFFF",
              fontFamily: '"Impact", "Arial Black", sans-serif',
              fontSize: isData ? 42 : card.title.length > 14 ? 50 : 58,
              lineHeight: 0.95,
              letterSpacing: 1,
              textTransform: "uppercase",
              WebkitTextStroke: "2px black",
              transform: card.kind === "reaction_card" ? `rotate(${Math.sin(localFrame * 0.7) * 2.5}deg)` : undefined,
            }}
          >
            {card.title}
          </div>
          <div style={{ display: "grid", gap: 10 }}>
            {card.lines.map((line, index) => (
              <div
                key={`${line}-${index}`}
                style={{
                  color: index === 0 ? "#FFFFFF" : "#E5E7EB",
                  background:
                    card.kind === "source_receipt"
                      ? "rgba(96,165,250,0.12)"
                      : card.kind === "playbook_card"
                        ? "rgba(52,211,153,0.12)"
                        : card.kind === "reaction_card"
                          ? "rgba(251,113,133,0.16)"
                          : "rgba(255,255,255,0.1)",
                  borderLeft: `8px solid ${accent}`,
                  padding: "10px 14px",
                  fontFamily: '"Arial Black", "Helvetica Neue", sans-serif',
                  fontSize: line.length > 38 ? 21 : line.length > 30 ? 24 : line.length > 20 ? 28 : 34,
                  lineHeight: 1.05,
                  textTransform: "uppercase",
                  transform:
                    card.kind === "playbook_card"
                      ? `translateX(${index * 8}px) rotate(${index % 2 === 0 ? -1 : 1}deg)`
                      : card.kind === "reaction_card"
                        ? `scale(${1 + Math.sin(localFrame * 0.5 + index) * 0.025})`
                      : undefined,
                }}
              >
                {card.kind === "playbook_card" ? `${index + 1}. ${line}` : card.kind === "reaction_card" ? `>> ${line}` : line}
              </div>
            ))}
          </div>
        </div>
      );
    }
    switch (broll.mediaType) {
      case "video":
        return <OffthreadVideo src={staticFile(src)} muted style={mediaStyle} delayRenderTimeoutInMilliseconds={120000} delayRenderRetries={2} />;
      case "gif":
        return (
          <Gif
            src={staticFile(src)}
            width={Math.round(1080 * 0.94)}
            height={Math.round(1920 * 0.46)}
            fit="cover"
          />
        );
      default:
        return <Img src={staticFile(src)} delayRenderTimeoutInMilliseconds={120000} delayRenderRetries={2} style={mediaStyle} />;
    }
  };

  return (
    <AbsoluteFill
      style={{
        justifyContent: "flex-start",
        alignItems: "center",
        paddingTop: frameConfig.paddingTop,
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          transform: `translateX(${impactShake}px) rotate(${frameConfig.rotate}deg) scale(${scale})`,
          opacity: outroOpacity,
          borderRadius: frameConfig.radius,
          width: frameConfig.width,
          height: frameConfig.height,
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          overflow: "hidden",
          background: frameConfig.background,
          border: frameConfig.border,
          boxShadow: "0 18px 45px rgba(0,0,0,0.58)",
          padding: isScreenshot ? 14 : 0,
        }}
      >
        {renderMedia()}
      </div>
    </AbsoluteFill>
  );
};

function cardLikeUrl(url: string): boolean {
  return url.startsWith("card://");
}

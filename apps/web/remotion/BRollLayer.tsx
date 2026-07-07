import {
  AbsoluteFill,
  Img,
  interpolate,
  Loop,
  OffthreadVideo,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { useEffect, useState } from "react";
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

function brollSlotKind(broll: FrameBroll): "product" | "cta" | "proof" | "hook" | "generic" {
  const descriptor = `${broll.url} ${broll.title ?? ""} ${broll.query ?? ""}`.toLowerCase();
  if (/\b(cta_card|qr|start trading)\b/.test(descriptor)) {
    return "cta";
  }
  if (/\b(proof_source|source_receipt|receipt|article)\b/.test(descriptor)) {
    return "proof";
  }
  if (/\b(hook_graphic|hook_eligible|authority)\b/.test(descriptor)) {
    return "hook";
  }
  if (
    /\b(product_bridge|trydapital|app ui|watchlist)\b/.test(descriptor) ||
    /\/generated\/broll\/dapital-dapital_clip_/i.test(broll.url)
  ) {
    return "product";
  }
  return "generic";
}

function brollFrameConfig(kind: ReturnType<typeof brollSlotKind>): {
  width: string;
  height: string;
  paddingTop: number;
  radius: number;
  rotate: number;
  objectFit: "cover" | "contain";
  background: string;
} {
  switch (kind) {
    case "product":
      return {
        width: "88%",
        height: "58%",
        paddingTop: 34,
        radius: 0,
        rotate: 0,
        objectFit: "contain",
        background: "transparent",
      };
    case "cta":
      return {
        width: "82%",
        height: "42%",
        paddingTop: 58,
        radius: 0,
        rotate: 0,
        objectFit: "contain",
        background: "transparent",
      };
    case "proof":
      return {
        width: "72%",
        height: "50%",
        paddingTop: 28,
        radius: 0,
        rotate: 0,
        objectFit: "contain",
        background: "transparent",
      };
    case "hook":
      return {
        width: "92%",
        height: "36%",
        paddingTop: 52,
        radius: 0,
        rotate: 0,
        objectFit: "cover",
        background: "transparent",
      };
    default:
      return {
        width: "90%",
        height: "38%",
        paddingTop: 54,
        radius: 0,
        rotate: 0,
        objectFit: "cover",
        background: "transparent",
      };
  }
}

/**
 * Large top cutaway. B-roll is paid-for visual context, so it should fill its
 * slot cleanly instead of sitting inside a framed card with dead space.
 */
export const BRollLayer: React.FC<{ broll: FrameBroll; visualStyle?: CreativeVisualStyle }> = ({
  broll,
  visualStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [mediaFailed, setMediaFailed] = useState(false);

  useEffect(() => {
    setMediaFailed(false);
  }, [broll.url]);

  const slotKind = brollSlotKind(broll);
  const maxDisplaySec = broll.spanning
    // Spanning clips deliberately hold across two lines — honor their full
    // absolute range (capped generously) instead of the per-slot display cap.
    ? Math.min(10, (broll.endFrame - broll.startFrame) / fps + 0.1)
    : slotKind === "product" || slotKind === "cta" || slotKind === "proof"
      ? 7.2
      : broll.mediaType === "video" || broll.mediaType === "gif"
        ? 5.6
        : 5.8;
  const maxDisplayFrames = Math.round(fps * maxDisplaySec);
  const visualEndFrame = Math.min(broll.endFrame, broll.startFrame + maxDisplayFrames);

  if (frame < broll.startFrame || frame >= visualEndFrame) {
    return null;
  }

  const localFrame = frame - broll.startFrame;
  const visibleDurationFrames = Math.max(1, visualEndFrame - broll.startFrame);
  const enter = spring({
    frame: localFrame,
    fps,
    config: { damping: 10, stiffness: 200, mass: 0.5 },
  });
  const introScale = 0.92 + enter * 0.08;
  const outroOpacity = interpolate(
    localFrame,
    [Math.max(0, visualEndFrame - broll.startFrame - 4), Math.max(1, visualEndFrame - broll.startFrame)],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  // Ken-Burns: still b-roll (AI images, cards, gifs) gets a slow continuous
  // zoom across its whole hold so it never reads as a dead frozen frame — the
  // motion the operator wanted from pixverse, at zero relay/throughput cost.
  // Videos already move, so they are exempt.
  const isStillBroll = broll.mediaType !== "video";
  const kenBurnsZoom = isStillBroll
    ? interpolate(localFrame, [0, visibleDurationFrames], [0, 0.1], { extrapolateRight: "clamp" })
    : 0;
  const scale = introScale + kenBurnsZoom;
  const motionPreset = visualStyle?.motionPreset ?? "subtle-zoom";
  const impactShake =
    localFrame < 10 && (cardLikeUrl(broll.url) || motionPreset === "pop-shake")
      ? Math.sin(localFrame * 1.7) * interpolate(localFrame, [0, 10], [motionPreset === "pop-shake" ? 8 : 5, 0], {
          extrapolateRight: "clamp",
        })
      : 0;

  const card = parseCardBroll(broll.url);
  const src = broll.url.startsWith("/") ? broll.url.slice(1) : broll.url;
  const mediaSrc = /^https?:\/\//i.test(src) ? src : staticFile(src);
  const frameConfig = brollFrameConfig(slotKind);

  const mediaStyle = {
    width: "100%",
    height: "100%",
    objectFit: frameConfig.objectFit,
    objectPosition: "center center",
    borderRadius: 0,
    // Match the gameplay background's punch so b-roll panels don't read as
    // washed-out next to it (operator: cluely b-roll looked low-saturation).
    // Skip cards — they're already vivid flat colors that over-saturate.
    filter: card ? undefined : "saturate(1.2) contrast(1.06) brightness(1.04)",
  };

  const renderMedia = () => {
    if (mediaFailed) {
      return (
        <div
          style={{
            ...mediaStyle,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "linear-gradient(135deg, rgba(8,13,24,0.95), rgba(30,41,59,0.9))",
          }}
        />
      );
    }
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
      case "video": {
        const sourceFrames = Math.round(
          fps * (broll.sourceDurationSec && broll.sourceDurationSec > 0 ? broll.sourceDurationSec : 1.35),
        );
        const loopDurationFrames = Math.max(8, Math.min(visibleDurationFrames, sourceFrames));
        // When the clip is longer than its on-screen window, show its TAIL, not
        // its lead-in — the payoff (e.g. Cluely's answer overlay surfacing) sits
        // at the end of these pre-trimmed sections, and starting from frame 0
        // cut it off right as it got good (operator, 2026-07-07). Leave a small
        // 0.2s head so the reveal isn't already mid-motion.
        const tailOffset = sourceFrames > loopDurationFrames + Math.round(fps * 0.3)
          ? Math.max(0, sourceFrames - loopDurationFrames - Math.round(fps * 0.2))
          : 0;
        return (
          <Loop durationInFrames={loopDurationFrames}>
            <OffthreadVideo
              src={mediaSrc}
              muted
              startFrom={tailOffset}
              style={mediaStyle}
              delayRenderTimeoutInMilliseconds={120000}
              delayRenderRetries={2}
            />
          </Loop>
        );
      }
      case "gif":
        return <Img src={mediaSrc} onError={() => setMediaFailed(true)} style={mediaStyle} />;
      default:
        return <Img src={mediaSrc} onError={() => setMediaFailed(true)} style={mediaStyle} />;
    }
  };

  return (
    <AbsoluteFill
      style={{
        justifyContent: "flex-start",
        alignItems: "center",
        paddingTop: frameConfig.paddingTop,
        pointerEvents: "none",
        zIndex: 10,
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
          border: "none",
          boxShadow: "none",
          padding: 0,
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

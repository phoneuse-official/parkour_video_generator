// remotion/CaptionLayer.tsx
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";

type FrameWord = {
  text: string;
  startFrame: number;
  endFrame: number;
  highlighted?: boolean;
  highlightColor?: string;
};

type FrameCaptionGroup = {
  text: string;
  startFrame: number;
  endFrame: number;
  words: FrameWord[];
  layout: {
    fontSize: number;
    lines: string[];
    tooDense?: boolean;
    yPercent?: number;
    xPercent?: number;
    maxWidth?: number;
    textAlign?: "left" | "center" | "right";
    anchor?: "left" | "center" | "right";
    themeId?: "classic-yellow" | "mint-white" | "sky-gold" | "pink-lemon" | "red-white";
    animationId?: "pop" | "rise" | "slide" | "drift";
  };
};

const CAPTION_THEMES: Record<
  NonNullable<FrameCaptionGroup["layout"]["themeId"]>,
  { base: string; active: string; highlight: string; shadow: string }
> = {
  "classic-yellow": {
    base: "#FFFF00",
    active: "#FFFFFF",
    highlight: "#EF4444",
    shadow: "0 6px 12px rgba(0,0,0,0.65)",
  },
  "mint-white": {
    base: "#52FFC7",
    active: "#FFFFFF",
    highlight: "#FACC15",
    shadow: "0 6px 14px rgba(0,0,0,0.7)",
  },
  "sky-gold": {
    base: "#7DD3FC",
    active: "#FFFFFF",
    highlight: "#FBBF24",
    shadow: "0 6px 14px rgba(0,0,0,0.7)",
  },
  "pink-lemon": {
    base: "#FB7185",
    active: "#FFF7AD",
    highlight: "#FFFFFF",
    shadow: "0 6px 14px rgba(0,0,0,0.72)",
  },
  "red-white": {
    base: "#F43F5E",
    active: "#FFFFFF",
    highlight: "#FACC15",
    shadow: "0 6px 14px rgba(0,0,0,0.72)",
  },
};

function wordsByRows(group: FrameCaptionGroup): FrameWord[][] {
  if (!group.layout?.lines?.length) {
    return [group.words];
  }

  const rows: FrameWord[][] = [];
  let cursor = 0;
  for (const line of group.layout.lines.slice(0, 2)) {
    const lineTokens = line.split(/\s+/).filter(Boolean);
    const row = group.words.slice(cursor, cursor + lineTokens.length);
    if (row.length > 0) {
      rows.push(row);
      cursor += row.length;
    }
  }

  if (cursor < group.words.length) {
    if (rows.length === 0) {
      rows.push(group.words.slice(cursor));
    } else {
      rows[rows.length - 1].push(...group.words.slice(cursor));
    }
  }

  return rows.slice(0, 2);
}

function activeWordForFrame(
  group: FrameCaptionGroup,
  frame: number,
): { word: FrameWord; index: number } {
  const directIndex = group.words.findIndex(
    (word) => frame >= word.startFrame && frame < word.endFrame,
  );
  if (directIndex !== -1) {
    return {
      word: group.words[directIndex],
      index: directIndex,
    };
  }

  for (let index = group.words.length - 1; index >= 0; index--) {
    if (frame >= group.words[index].startFrame) {
      return {
        word: group.words[index],
        index,
      };
    }
  }

  return {
    word: group.words[0],
    index: 0,
  };
}

function captionEntranceTransform(params: {
  animationId: NonNullable<FrameCaptionGroup["layout"]["animationId"]>;
  frame: number;
  anchor: "left" | "center" | "right";
}): { transform: string; opacity: number } {
  const opacity = interpolate(params.frame, [0, 4], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  if (params.animationId === "rise") {
    const y = interpolate(params.frame, [0, 7], [22, 0], {
      extrapolateRight: "clamp",
    });
    const scale = interpolate(params.frame, [0, 7], [0.98, 1], {
      extrapolateRight: "clamp",
    });
    return { transform: `translateY(${y}px) scale(${scale})`, opacity };
  }

  if (params.animationId === "slide") {
    const direction = params.anchor === "right" ? 1 : -1;
    const x = interpolate(params.frame, [0, 7], [direction * 34, 0], {
      extrapolateRight: "clamp",
    });
    return { transform: `translateX(${x}px)`, opacity };
  }

  if (params.animationId === "drift") {
    const y = interpolate(params.frame, [0, 8], [10, 0], {
      extrapolateRight: "clamp",
    });
    const x = Math.sin(params.frame * 0.13) * 3.5;
    const scale = interpolate(params.frame, [0, 8], [0.985, 1], {
      extrapolateRight: "clamp",
    });
    return { transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity };
  }

  const scale = interpolate(params.frame, [0, 3, 7], [0.9, 1.045, 1], {
    extrapolateRight: "clamp",
  });
  return { transform: `scale(${scale})`, opacity };
}

/**
 * Multi-word grouped captions in a TikTok/Reels-safe position.
 * Shows 2-4 word groups, with the currently active word highlighted inside
 * the group for a karaoke-style effect.
 */
export const CaptionLayer: React.FC<{ groups: FrameCaptionGroup[] }> = ({ groups }) => {
  const frame = useCurrentFrame();

  const directActiveGroup = groups.find(
    (group) => frame >= group.startFrame && frame < group.endFrame,
  );
  const heldActiveGroup = directActiveGroup
    ? null
    : [...groups]
        .reverse()
        .find((group) => {
          if (frame < group.endFrame || frame - group.endFrame > 6) {
            return false;
          }
          const nextGroup = groups.find((candidate) => candidate.startFrame > group.endFrame);
          return nextGroup ? frame < nextGroup.startFrame : true;
        });
  const activeGroup = directActiveGroup ?? heldActiveGroup;
  if (!activeGroup) return null;

  const { word: activeWord, index: activeWordIndex } = activeWordForFrame(
    activeGroup,
    frame,
  );

  const localFrame = Math.max(0, frame - activeWord.startFrame);
  const activeScale = activeWord.highlighted
    ? interpolate(localFrame, [0, 3, 6], [1.0, 1.055, 1.015], {
        extrapolateRight: "clamp",
      })
    : interpolate(localFrame, [0, 2, 4], [1.0, 1.025, 1.0], {
        extrapolateRight: "clamp",
      });

  // Highlighted: multi-color emphasis with the same thick black stroke.
  // Normal: bright yellow with the same stroke.
  const rawText = activeGroup.text || activeGroup.words.map((word) => word.text).join(" ");
  const textLengthScale = rawText.length > 26 ? 0.82 : rawText.length > 20 ? 0.9 : 0.96;
  const fontSize = Math.min(118, Math.round((activeGroup.layout?.fontSize ?? 92) * textLengthScale));
  const rows = wordsByRows(activeGroup);
  const theme = CAPTION_THEMES[activeGroup.layout?.themeId ?? "classic-yellow"];
  const xPercent = activeGroup.layout?.xPercent ?? 50;
  const rawYPercent = activeGroup.layout?.yPercent ?? 50;
  const yPercent =
    rawYPercent > 84
      ? 84
      : rawYPercent < 30
        ? 36
        : Math.max(36, Math.min(84, rawYPercent));
  const anchor = activeGroup.layout?.anchor ?? "center";
  const translateX =
    anchor === "left" ? "0%" : anchor === "right" ? "-100%" : "-50%";
  const maxWidth = Math.min(900, activeGroup.layout?.maxWidth ?? 900);
  const textAlign = activeGroup.layout?.textAlign ?? "center";
  const captionHeight = Math.ceil(fontSize * (rows.length > 1 ? 2.12 : 1.34));
  const groupLocalFrame = Math.max(0, frame - activeGroup.startFrame);
  const animation = captionEntranceTransform({
    animationId: activeGroup.layout?.animationId ?? "pop",
    frame: groupLocalFrame,
    anchor,
  });

  return (
    <AbsoluteFill
      style={{
        justifyContent: "flex-start",
        alignItems: "flex-start",
        pointerEvents: "none",
        zIndex: 60,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: `${xPercent}%`,
          top: `${yPercent}%`,
          transform: `translate(${translateX}, -50%) ${animation.transform}`,
          fontFamily: '"Impact", "Arial Black", "Helvetica Neue", sans-serif',
          fontSize,
          fontWeight: 900,
          color: theme.base,
          WebkitTextStroke: `${Math.max(5, Math.round(fontSize * 0.075))}px black`,
          textShadow: theme.shadow,
          textTransform: "uppercase",
          letterSpacing: 0,
          padding: `${Math.max(8, Math.round(fontSize * 0.07))}px 14px`,
          textAlign,
          width: maxWidth,
          maxWidth,
          minHeight: captionHeight,
          maxHeight: Math.max(captionHeight, 330),
          lineHeight: 1.02,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignContent: "center",
          rowGap: Math.max(2, fontSize * 0.02),
          overflow: "hidden",
          background: "transparent",
          borderRadius: 0,
          boxShadow: "none",
          opacity: animation.opacity,
        }}
      >
        {rows.map((row, rowIndex) => (
          <div
            key={`row-${rowIndex}-${activeGroup.startFrame}`}
            style={{
              display: "flex",
              justifyContent:
                textAlign === "left"
                  ? "flex-start"
                  : textAlign === "right"
                    ? "flex-end"
                    : "center",
              alignItems: "center",
              columnGap: Math.max(10, fontSize * 0.1),
              minWidth: 0,
              width: "100%",
              overflow: "hidden",
            }}
          >
            {row.map((word) => {
              const index = activeGroup.words.indexOf(word);
              const isActive = index === activeWordIndex;
              const color = word.highlighted
                ? word.highlightColor ?? theme.highlight
                : isActive
                  ? theme.active
                  : theme.base;

              return (
                <span
                  key={`${word.text}-${word.startFrame}`}
                  style={{
                    color,
                    display: "inline-block",
                    transform: isActive ? `scale(${activeScale})` : undefined,
                    transformOrigin: "center",
                    transition: "color 80ms linear",
                    whiteSpace: "nowrap",
                    maxWidth: "100%",
                    minWidth: 0,
                    flexShrink: 1,
                  }}
                >
                  {word.text.trim()}
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};

// lib/toFrameSegments.ts
import type {
  FrameCaptionGroup,
  FrameSegment,
  GenerateResponse,
  MainCompositionInputProps,
  CreativeVisualStyle,
} from "./types";
import { formatCaptionText, rebalanceReadableCaptionChunks } from "./captionPhraseGrouping";
import { alignCaptionWordsToTimings } from "./ttsText";
import { exclusiveBeatAudioPlaybackRate, isExclusiveBeatCompany } from "./beatTimeline";

/** Tail room added after each spoken line so the final word is never clipped
 * at the sequence boundary. 4 frames at 30fps; see the comment where it is
 * applied in toFrameSegments. */
const SPEECH_TAIL_PAD_SEC = 4 / 30;

function wordVisualWidth(text: string): number {
  const cleanText = text.replace(/[.,!?;:]+$/g, "");
  const weight =
    /[MW@#%]/.test(cleanText) ? 1.24 :
    /\d{4,}/.test(cleanText) ? 1.08 :
    /\d/.test(cleanText) ? 0.92 :
    /[A-Z]{2,}|\/|\./.test(cleanText) ? 1.08 :
    1;
  return Math.max(0.8, cleanText.length * weight);
}

function visualWidth(items: FrameSegment["words"]): number {
  return items.reduce(
    (sum, item) => sum + wordVisualWidth(item.text),
    Math.max(0, items.length - 1) * 0.75,
  );
}

function hasHardToken(items: FrameSegment["words"]): boolean {
  return items.some((item) => /(\d{4,}|\/|\.co\b|[A-Z]{2,})/.test(item.text));
}

function captionTokenWeight(text: string): number {
  const cleanText = text.replace(/[.,!?;:]+$/g, "");
  if (/^\d+$/.test(cleanText)) {
    return Math.max(0.8, Math.min(1.9, cleanText.length * 0.22));
  }
  if (/[A-Z]{2,}|\/|\.co\b/.test(cleanText)) {
    return Math.max(1.1, Math.min(2.4, cleanText.length * 0.16));
  }
  return Math.max(0.75, Math.min(2.25, cleanText.length * 0.14));
}

function captionPauseWeight(text: string): number {
  if (/[.!?]$/.test(text)) {
    return 0.48;
  }
  if (/[,;:]$/.test(text)) {
    return 0.18;
  }
  return 0.04;
}

function linearizeFrameWords(
  words: FrameSegment["words"],
  durationInFrames: number,
): FrameSegment["words"] {
  if (words.length === 0) {
    return words;
  }

  const startFrame = 0;
  const endFrame = Math.max(startFrame + words.length * 2, durationInFrames - 5);
  const span = Math.max(1, endFrame - startFrame);
  const units =
    words.reduce((sum, word, index) => {
      const pause = index === words.length - 1 ? 0 : captionPauseWeight(word.text);
      return sum + captionTokenWeight(word.text) + pause;
    }, 0) || words.length;

  let cursor = startFrame;
  return words.map((word, index) => {
    const duration = Math.max(2, Math.round((span * captionTokenWeight(word.text)) / units));
    const nextStart = cursor + duration;
    const roundedStart = Math.round(cursor);
    const frameWord = {
      ...word,
      startFrame: Math.max(0, Math.min(durationInFrames - 1, roundedStart)),
      endFrame: Math.max(
        roundedStart + 1,
        Math.min(durationInFrames, Math.round(nextStart)),
      ),
    };
    cursor = nextStart + (span * (index === words.length - 1 ? 0 : captionPauseWeight(word.text))) / units;
    if (index === words.length - 1) {
      frameWord.endFrame = Math.max(frameWord.startFrame + 1, Math.min(durationInFrames, endFrame));
    }
    return frameWord;
  });
}

function shouldRebuildCaptionTiming(
  words: FrameSegment["words"],
  durationInFrames: number,
): boolean {
  if (words.length <= 1) {
    return false;
  }

  let maxGap = 0;
  let collapsed = 0;
  let overlaps = 0;
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word.endFrame - word.startFrame <= 2) {
      collapsed += 1;
    }
    const previous = words[index - 1];
    if (previous) {
      const gap = word.startFrame - previous.endFrame;
      maxGap = Math.max(maxGap, gap);
      if (gap < -2) overlaps += 1;
    }
  }

  const first = words[0];
  const last = words[words.length - 1];
  return (
    first.startFrame > 8 ||
    maxGap > 12 ||
    last.endFrame < durationInFrames - 36 ||
    last.endFrame > durationInFrames + 8 ||
    overlaps > 0 ||
    collapsed >= Math.max(3, Math.floor(words.length * 0.1))
  );
}

function rebuildWordsFromText(
  text: string,
  durationInFrames: number,
): FrameSegment["words"] {
  const tokens = text.split(/\s+/).map((token) => token.trim()).filter(Boolean);
  return linearizeFrameWords(
    tokens.map((token) => ({
      text: token,
      startFrame: 0,
      endFrame: 1,
    })),
    durationInFrames,
  );
}

function normalizeCaptionWords(
  words: FrameSegment["words"],
  text: string,
  durationInFrames: number,
  fps: number,
): FrameSegment["words"] {
  const sourceWords = words.length > 0 ? words : rebuildWordsFromText(text, durationInFrames);
  if (sourceWords.length === 0) {
    return sourceWords;
  }

  if (shouldRebuildCaptionTiming(sourceWords, durationInFrames)) {
    return linearizeFrameWords(sourceWords, durationInFrames);
  }

  const aligned = alignCaptionWordsToTimings(
    sourceWords.map((word) => word.text).join(" "),
    sourceWords.map((word) => ({
      text: word.text,
      start: word.startFrame / fps,
      end: word.endFrame / fps,
    })),
    undefined,
    durationInFrames / fps,
  );

  return aligned.map((word) => {
    const startFrame = Math.max(
      0,
      Math.min(durationInFrames - 1, Math.round(word.start * fps)),
    );
    const endFrame = Math.max(
      startFrame + 1,
      Math.min(durationInFrames, Math.round(word.end * fps)),
    );
    return {
      ...word,
      startFrame,
      endFrame,
    };
  });
}

function groupWords(
  words: FrameSegment["words"],
  options: {
    hasBroll: boolean;
    segmentEndFrame: number;
    speaker: string;
    visualStyle?: CreativeVisualStyle;
  },
): FrameCaptionGroup[] {
  const chunks: Array<FrameSegment["words"]> = [];
  let current: FrameSegment["words"] = [];
  const maxVisualWidth = 14.8;
  const maxWordsPerGroup = 3;
  const minWordsPerGroup = 2;

  for (const word of words) {
    const prev = current[current.length - 1];
    const nextChunk = [...current, word];
    const shouldBreak =
      current.length >= maxWordsPerGroup ||
      visualWidth(nextChunk) > maxVisualWidth ||
      (current.length >= minWordsPerGroup &&
        /[.!?]$/.test(prev?.text ?? ""));

    if (current.length > 0 && shouldBreak) {
      chunks.push(current);
      current = [];
    }

    current.push(word);
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  // Avoid awkward one-word flashes like "62", "Good", or "the".
  for (let index = 0; index < chunks.length; index++) {
    if (chunks[index].length !== 1) {
      continue;
    }
    const next = chunks[index + 1];
    const previous = chunks[index - 1];
    if (next && visualWidth([...chunks[index], ...next]) <= maxVisualWidth + 5) {
      chunks[index] = [...chunks[index], ...next];
      chunks.splice(index + 1, 1);
      index -= 1;
    } else if (previous && visualWidth([...previous, chunks[index][0]]) <= maxVisualWidth + 5) {
      previous.push(chunks[index][0]);
      chunks.splice(index, 1);
      index -= 1;
    } else if (next) {
      chunks[index].push(next.shift()!);
      if (next.length === 0) {
        chunks.splice(index + 1, 1);
      }
    } else if (previous) {
      chunks[index].unshift(previous.pop()!);
    }
  }

  const minDisplayFrames = 22;
  const readableChunks = rebalanceReadableCaptionChunks(chunks, {
    displayWidth: visualWidth,
    maxDisplayWidth: maxVisualWidth + 4,
    maxWords: 4,
  });
  chunks.splice(0, chunks.length, ...readableChunks);

  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index];
    const naturalFrames = chunk[chunk.length - 1].endFrame - chunk[0].startFrame;
    if (naturalFrames >= (hasHardToken(chunk) ? 24 : 16)) {
      continue;
    }
    const next = chunks[index + 1];
    const previous = chunks[index - 1];
    if (next && visualWidth([...chunk, ...next]) <= maxVisualWidth + 5) {
      chunks[index] = [...chunk, ...next];
      chunks.splice(index + 1, 1);
      index -= 1;
    } else if (previous && visualWidth([...previous, ...chunk]) <= maxVisualWidth + 5) {
      previous.push(...chunk);
      chunks.splice(index, 1);
      index -= 1;
    }
  }

  const buildLayout = (chunk: FrameSegment["words"]): FrameCaptionGroup["layout"] => {
    const width = visualWidth(chunk);
    const longest = Math.max(...chunk.map((item) => item.text.length), 1);
    const hasExpandedToken = hasHardToken(chunk);
    const fontSize = Math.round(
      Math.max(
        78,
        Math.min(
          164,
          164 -
            Math.max(0, width - 9) * 5.0 -
            Math.max(0, longest - 10) * 4.4 -
            (hasExpandedToken ? 5 : 0),
        ),
      ),
    );

    const lines: string[] = [];
    let lineItems: FrameSegment["words"] = [];
    let lineWidth = 0;
    const maxLineWidth = Math.max(9.4, width / 2 + 1.0);
    for (const item of chunk) {
      const itemWidth = visualWidth([item]);
      if (lineItems.length > 0 && lineWidth + itemWidth > maxLineWidth && lines.length < 1) {
        lines.push(formatCaptionText(lineItems));
        lineItems = [];
        lineWidth = 0;
      }
      lineItems.push(item);
      lineWidth += itemWidth + 0.75;
    }
    if (lineItems.length > 0) {
      lines.push(formatCaptionText(lineItems));
    }

    const preset = options.visualStyle?.captionPreset ?? "bottom-center";
    const speaker = options.speaker.toLowerCase();
    const speakerIsPeter = speaker === "peter";
    const sideX = preset === "lower-left" ? 6 : preset === "lower-right" ? 94 : 50;
    const sideAlign = preset === "lower-left" ? "left" : preset === "lower-right" ? "right" : "center";
    const centeredBrollCaption = {
      xPercent: 50,
      yPercent: 72,
      maxWidth: 940,
      textAlign: "center" as const,
      anchor: "center" as const,
    };
    const layoutByPreset: Pick<
      FrameCaptionGroup["layout"],
      "xPercent" | "yPercent" | "maxWidth" | "textAlign" | "anchor"
    > = options.hasBroll
      ? centeredBrollCaption
      : preset === "top-center"
        ? { xPercent: 50, yPercent: 36, maxWidth: 1040, textAlign: "center", anchor: "center" }
        : preset === "lower-left" || preset === "lower-right"
          ? { xPercent: sideX, yPercent: 56, maxWidth: 820, textAlign: sideAlign, anchor: sideAlign }
          : preset === "speaker-split"
            ? {
                xPercent: speakerIsPeter ? 6 : 94,
                yPercent: speakerIsPeter ? 55 : 18,
                maxWidth: 820,
                textAlign: speakerIsPeter ? "left" : "right",
                anchor: speakerIsPeter ? "left" : "right",
              }
            : preset === "broll-aware"
              ? {
                  xPercent: 50,
                  yPercent: 44,
                  maxWidth: 1040,
                  textAlign: "center",
                  anchor: "center",
                }
              : { xPercent: 50, yPercent: 50, maxWidth: 1040, textAlign: "center", anchor: "center" };

    return {
      fontSize,
      lines: lines.slice(0, 2),
      tooDense: width > maxVisualWidth + 1.5 || longest > 18,
      ...layoutByPreset,
      themeId: options.visualStyle?.captionPalette,
      animationId: options.visualStyle?.captionAnimation,
    };
  };
  return chunks.map((chunk, index) => {
    const next = chunks[index + 1];
    const startFrame = chunk[0].startFrame;
    const naturalEndFrame = chunk[chunk.length - 1].endFrame;
    const readableEndFrame = Math.max(
      naturalEndFrame,
      startFrame + (hasHardToken(chunk) ? minDisplayFrames + 8 : minDisplayFrames),
    );
    const endFrame = next
      ? (() => {
          const nextStartFrame = Math.min(options.segmentEndFrame, next[0].startFrame);
          return Math.max(startFrame + 1, nextStartFrame);
        })()
      : (() => {
          const baseEndFrame = Math.min(readableEndFrame, options.segmentEndFrame);
          return Math.max(baseEndFrame, options.segmentEndFrame);
        })();

    return {
      text: formatCaptionText(chunk),
      startFrame,
      endFrame: Math.max(startFrame + 1, endFrame),
      words: chunk,
      layout: buildLayout(chunk),
    };
  });
}

export function captionCoverageReport(props: MainCompositionInputProps): {
  coveragePercent: number;
  gapFrames: number;
  emptyCaptionSegments: number;
} {
  let totalFrames = 0;
  let coveredFrames = 0;
  let emptyCaptionSegments = 0;

  for (const segment of props.segments) {
    const wordStartFrame = Math.min(...segment.words.map((word) => word.startFrame));
    const wordEndFrame = Math.max(...segment.words.map((word) => word.endFrame));
    if (
      segment.words.length === 0 ||
      !Number.isFinite(wordStartFrame) ||
      !Number.isFinite(wordEndFrame) ||
      wordEndFrame <= wordStartFrame
    ) {
      continue;
    }

    const speechStartFrame = Math.max(0, Math.min(segment.durationInFrames, wordStartFrame));
    const speechEndFrame = Math.max(
      speechStartFrame,
      Math.min(segment.durationInFrames, wordEndFrame),
    );
    totalFrames += speechEndFrame - speechStartFrame;
    if (segment.captionGroups.length === 0) {
      emptyCaptionSegments += 1;
      continue;
    }

    const covered = new Set<number>();
    for (const group of segment.captionGroups) {
      const start = Math.max(
        speechStartFrame,
        Math.min(speechEndFrame, group.startFrame),
      );
      const end = Math.max(start, Math.min(speechEndFrame, group.endFrame));
      for (let frame = start; frame < end; frame++) {
        covered.add(frame);
      }
    }
    coveredFrames += covered.size;
  }

  const gapFrames = Math.max(0, totalFrames - coveredFrames);
  return {
    coveragePercent: totalFrames > 0 ? Math.round((coveredFrames / totalFrames) * 10000) / 100 : 100,
    gapFrames,
    emptyCaptionSegments,
  };
}

function hasSuspiciousFrameCaptionTiming(segment: FrameSegment): boolean {
  if (segment.words.length <= 1) {
    return false;
  }

  let maxWordGap = 0;
  let collapsedWords = 0;
  for (let index = 0; index < segment.words.length; index++) {
    const word = segment.words[index];
    if (word.endFrame - word.startFrame <= 2) {
      collapsedWords += 1;
    }
    const previous = segment.words[index - 1];
    if (previous) {
      maxWordGap = Math.max(maxWordGap, word.startFrame - previous.endFrame);
    }
  }

  const hasLongCaptionHold = segment.captionGroups.some(
    (group) => group.endFrame - group.startFrame > 110,
  );
  return (
    maxWordGap > 12 ||
    hasLongCaptionHold ||
    collapsedWords >= Math.max(3, Math.floor(segment.words.length * 0.1))
  );
}

export function repairFrameCaptionTimelines(
  props: MainCompositionInputProps,
): MainCompositionInputProps {
  const fps = props.fps || 30;
  let changed = false;
  const segments = props.segments.map((segment) => {
    if (!hasSuspiciousFrameCaptionTiming(segment)) {
      return segment;
    }

    changed = true;
    const repairedWords = normalizeCaptionWords(
      segment.words,
      segment.text,
      segment.durationInFrames,
      fps,
    );

    return {
      ...segment,
      words: repairedWords,
      captionGroups: groupWords(repairedWords, {
        hasBroll: segment.broll !== null,
        segmentEndFrame: segment.durationInFrames,
        speaker: segment.speaker,
        visualStyle: props.visualStyle,
      }),
    };
  });

  return changed
    ? {
        ...props,
        segments,
      }
    : props;
}

/**
 * Converts a server `GenerateResponse` (seconds-based) into Remotion
 * `MainCompositionInputProps` (frames-based). Used by both the API route
 * (to persist a render-ready props file) and the page (to feed <Player />),
 * so the conversion lives in one place.
 */
export function toFrameSegments(
  resp: GenerateResponse,
): MainCompositionInputProps {
  const fps = resp.fps;

  const audioPlaybackRateForSegment = (speaker: string): number => {
    if (!isExclusiveBeatCompany(resp.companyId)) {
      return 1;
    }
    return exclusiveBeatAudioPlaybackRate(speaker, resp.playbackRates);
  };

  // Accumulate time in seconds before converting so per-segment rounding
  // errors don't stack across the timeline.
  let accSec = 0;
  const segments: FrameSegment[] = resp.segments.map((seg) => {
    const audioPlaybackRate = audioPlaybackRateForSegment(seg.speaker);
    // Operator report (2026-07-24): Peter's final word was being clipped on
    // many lines. Each slot used to equal the sped-up audio length exactly,
    // so Remotion cut the audio the instant the line ended — a trailing
    // consonant sitting at the very end of the mp3 (plus the decoder's ~26ms
    // priming delay) fell outside the sequence. Peter suffered most because
    // his 1.18x rate compresses his absolute trailing room the hardest.
    // Give every line a short tail so the last word finishes and lines get a
    // natural breath instead of butting together.
    const effectiveDurationSec = seg.durationSec / audioPlaybackRate +
      (isExclusiveBeatCompany(resp.companyId) ? SPEECH_TAIL_PAD_SEC : 0);
    const startFrame = Math.round(accSec * fps);
    accSec += effectiveDurationSec;
    const endFrame = Math.round(accSec * fps);
    const durationInFrames = Math.max(1, endFrame - startFrame);
    const brolls = (seg.brolls?.length ? seg.brolls : seg.broll ? [seg.broll] : [])
      .map((item) => {
        const startFrame = Math.max(0, Math.round((item.start / audioPlaybackRate) * fps));
        const endFrame = Math.min(
          durationInFrames,
          Math.max(startFrame + 1, Math.round((item.end / audioPlaybackRate) * fps)),
        );
        return {
          ...item,
          startFrame,
          endFrame,
        };
      })
      .filter((item) => item.endFrame > item.startFrame);
    const broll = brolls[0] ?? null;
    const rawWords = seg.words.map((w) => {
      const rawStartFrame = Math.round((w.start / audioPlaybackRate) * fps);
      const startFrame = Math.max(
        0,
        Math.min(Math.max(0, durationInFrames - 1), rawStartFrame),
      );
      const rawEndFrame = Math.round((w.end / audioPlaybackRate) * fps);
      const endFrame = Math.max(
        startFrame + 1,
        Math.min(durationInFrames, rawEndFrame),
      );
      return {
        text: w.text,
        startFrame,
        endFrame,
        highlighted: w.highlighted,
        highlightColor: w.highlightColor,
      };
    });
    const normalizedWords = normalizeCaptionWords(rawWords, seg.text, durationInFrames, fps);
    // The tail pad added above sits after the last word's own timing, so hold
    // the final word (and therefore the final caption group) to the end of the
    // slot. Otherwise every line would flash a caption-less gap while the
    // speech tail finishes.
    const words = normalizedWords.length > 0
      ? normalizedWords.map((word, index) => (
        index === normalizedWords.length - 1 && word.endFrame < durationInFrames
          ? { ...word, endFrame: durationInFrames }
          : word
      ))
      : normalizedWords;
    const captionGroups = groupWords(words, {
      hasBroll: broll !== null,
      segmentEndFrame: durationInFrames,
      speaker: seg.speaker,
      visualStyle: resp.visualStyle,
    });
    return {
      id: seg.id,
      lineNumber: seg.lineNumber,
      text: seg.text,
      scriptMode: seg.scriptMode ?? resp.scriptMode,
      speaker: seg.speaker,
      audioUrl: seg.audioUrl,
      audioPlaybackRate,
      durationInFrames,
      broll,
      brolls,
      words,
      captionGroups,
    };
  });
  return {
    fps: 30,
    companyId: resp.companyId,
    companyAssetFolder: resp.companyAssetFolder,
    scriptMode: resp.scriptMode,
    background: resp.background ?? null,
    visualStyle: resp.visualStyle,
    authoritativeQualityContract: resp.authoritativeQualityContract,
    qualityReport: resp.qualityReport,
    segments,
  };
}

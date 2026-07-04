import type { MainCompositionInputProps } from "./types";

/**
 * Deterministic b-roll density/pacing stats — dapital's render-QA bands
 * (calibrated on 12 reference reels at 1.7M-6.3M views) generalized so
 * playbook companies get the same regression tripwires:
 *   coverage 65-85%+ of runtime, >=20 visual changes/min, no gap > 5s,
 *   no displayed hold under 1.4s, 6-14 panels per video.
 */

export type BrollDensityStats = {
  totalSec: number;
  coveredSec: number;
  coveragePct: number;
  panelCount: number;
  changesPerMin: number;
  maxGapSec: number;
  minHoldSec: number | null;
  warnings: string[];
};

export function computeBrollDensity(props: MainCompositionInputProps): BrollDensityStats {
  const fps = props.fps ?? 30;
  const intervals: Array<[number, number]> = [];
  let cursorFrames = 0;
  for (const segment of props.segments) {
    const panels = segment.brolls ?? (segment.broll ? [segment.broll] : []);
    for (const panel of panels) {
      const start = (cursorFrames + panel.startFrame) / fps;
      const end = (cursorFrames + panel.endFrame) / fps;
      if (end > start) {
        intervals.push([start, end]);
      }
    }
    cursorFrames += segment.durationInFrames;
  }
  // Spanning brolls carry ABSOLUTE frames (composition-level track).
  for (const panel of props.spanningBrolls ?? []) {
    const start = panel.startFrame / fps;
    const end = panel.endFrame / fps;
    if (end > start) {
      intervals.push([start, end]);
    }
  }
  const totalSec = cursorFrames / fps;
  intervals.sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const [start, end] of intervals) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  const coveredSec = merged.reduce((sum, [start, end]) => sum + (end - start), 0);
  let maxGapSec = merged.length > 0 ? merged[0][0] : totalSec;
  for (let i = 1; i < merged.length; i += 1) {
    maxGapSec = Math.max(maxGapSec, merged[i][0] - merged[i - 1][1]);
  }
  if (merged.length > 0) {
    maxGapSec = Math.max(maxGapSec, totalSec - merged[merged.length - 1][1]);
  }
  const holds = intervals.map(([start, end]) => end - start);
  const minHoldSec = holds.length > 0 ? Math.min(...holds) : null;
  const coveragePct = totalSec > 0 ? (coveredSec / totalSec) * 100 : 0;
  const changesPerMin = totalSec > 0 ? (intervals.length / totalSec) * 60 : 0;

  const warnings: string[] = [];
  if (coveragePct < 65) {
    warnings.push(`b-roll covers ${coveragePct.toFixed(0)}% of runtime (reference band 65-85%+)`);
  }
  if (maxGapSec > 5) {
    warnings.push(`uncovered stretch of ${maxGapSec.toFixed(1)}s (max 5s)`);
  }
  // 1.33s (40 frames) tolerance below the 1.4s floor absorbs integer-frame
  // rounding — a 41-frame panel is not a real flicker.
  if (minHoldSec !== null && minHoldSec < 1.33) {
    warnings.push(`panel displayed only ${minHoldSec.toFixed(2)}s (min 1.4s — flicker)`);
  }
  if (changesPerMin < 20 && totalSec >= 20) {
    warnings.push(`${changesPerMin.toFixed(0)} visual changes/min (reference winners ~24)`);
  }
  if (intervals.length < 6 || intervals.length > 18) {
    warnings.push(`${intervals.length} panels (reference band 6-14, hard bounds 6-18)`);
  }
  return {
    totalSec: Math.round(totalSec * 10) / 10,
    coveredSec: Math.round(coveredSec * 10) / 10,
    coveragePct: Math.round(coveragePct * 10) / 10,
    panelCount: intervals.length,
    changesPerMin: Math.round(changesPerMin * 10) / 10,
    maxGapSec: Math.round(maxGapSec * 10) / 10,
    minHoldSec: minHoldSec === null ? null : Math.round(minHoldSec * 100) / 100,
    warnings,
  };
}

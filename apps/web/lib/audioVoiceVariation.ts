import "server-only";

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type { VoiceVariationId } from "@/lib/types";

const execFileAsync = promisify(execFile);
const OUTPUT_SAMPLE_RATE = 44100;

const VOICE_VARIATION_SEMITONES: Record<VoiceVariationId, number> = {
  natural: 0,
  "slightly-bright": 0.35,
  bright: 0.7,
  "slightly-deep": -0.35,
  deep: -0.7,
};

function pitchFactor(variationId: VoiceVariationId): number {
  return 2 ** (VOICE_VARIATION_SEMITONES[variationId] / 12);
}

// TTS clips arrive with dead air on both ends; left in, it stacks with the
// inter-segment pause and makes the Peter/Stewie handoffs feel sluggish. Trim
// leading + trailing silence below -45dB (a clear speech transient never
// dips that low, so words aren't clipped) so segments start on the voice.
// `trimSilence: false` opts out (e.g. a caller that already trimmed).
const SILENCE_TRIM_FILTERS = [
  "silenceremove=start_periods=1:start_duration=0.015:start_threshold=-45dB:detection=peak",
  "areverse",
  "silenceremove=start_periods=1:start_duration=0.06:start_threshold=-45dB:detection=peak",
  "areverse",
];

export async function writeSpeechAudioWithVoiceVariation(params: {
  audio: Buffer;
  outputPath: string;
  variationId?: VoiceVariationId;
  trimSilence?: boolean;
}): Promise<Buffer> {
  const variationId = params.variationId ?? "natural";
  const factor = pitchFactor(variationId);
  const tempoFactor = 1 / factor;
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "parkour-voice-"));
  const inputPath = path.join(tmpDir, "input.mp3");

  try {
    await writeFile(inputPath, params.audio);
    const pitchFilters = variationId === "natural"
      ? [`aresample=${OUTPUT_SAMPLE_RATE}`]
      : [
          `asetrate=${OUTPUT_SAMPLE_RATE}*${factor.toFixed(6)}`,
          `aresample=${OUTPUT_SAMPLE_RATE}`,
          `atempo=${tempoFactor.toFixed(6)}`,
        ];
    const audioFilter = params.trimSilence === false
      ? pitchFilters
      : [...pitchFilters, ...SILENCE_TRIM_FILTERS];
    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-vn",
      "-filter:a",
      audioFilter.join(","),
      "-codec:a",
      "libmp3lame",
      "-q:a",
      "3",
      params.outputPath,
    ]);
    return await readFile(params.outputPath);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

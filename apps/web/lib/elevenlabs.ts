// lib/elevenlabs.ts
// TTS wrapper supporting ElevenLabs and Fish Audio.

import { loadEnvFiles } from "./loadEnv";
import { wordsFromCharacterAlignment } from "./ttsText";
import type { Word } from "./types";

const BASE_URL = "https://api.elevenlabs.io/v1/text-to-speech";
const FISH_BASE_URL = "https://api.fish.audio";
const TTS_FETCH_TIMEOUT_MS = Number(process.env.TTS_FETCH_TIMEOUT_MS ?? 45_000);

type SynthesizeSpeechResult = {
  audio: Buffer;
  words: Word[] | null;
  timingSource: "elevenlabs" | "none";
};

type ElevenLabsAlignment = {
  characters?: string[];
  character_start_times_seconds?: number[];
  character_end_times_seconds?: number[];
};

type ElevenLabsTimestampResponse = {
  audio_base64?: string;
  alignment?: ElevenLabsAlignment;
  normalized_alignment?: ElevenLabsAlignment;
};

async function fetchTtsWithTimeout(
  url: string,
  init: RequestInit,
  label: string,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TTS_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut) {
      throw new Error(`${label} timed out after ${Math.round(TTS_FETCH_TIMEOUT_MS / 1000)}s.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Converts a line of text to an mp3 using a specific ElevenLabs voice.
 * Returns the raw mp3 bytes as a Buffer.
 * Throws on any non-2xx response, with the body text in the error message.
 */
export async function synthesizeSpeech(params: {
  text: string;
  voice:
    | {
        provider: "elevenlabs";
        voiceId: string;
      }
    | {
        provider: "fish";
        referenceEnvVar: string;
        speed?: number;
      };
}): Promise<Buffer> {
  const result = await synthesizeSpeechDetailed(params);
  return result.audio;
}

export async function synthesizeSpeechDetailed(params: {
  text: string;
  voice:
    | {
        provider: "elevenlabs";
        voiceId: string;
      }
    | {
        provider: "fish";
        referenceEnvVar: string;
        speed?: number;
      };
}): Promise<SynthesizeSpeechResult> {
  await loadEnvFiles();

  if (params.voice.provider === "fish") {
    const apiKey = process.env.FISH_API_KEY;
    if (!apiKey) {
      throw new Error("Missing FISH_API_KEY in .env.local");
    }

    const referenceId = process.env[params.voice.referenceEnvVar];
    if (!referenceId) {
      throw new Error(`Missing ${params.voice.referenceEnvVar} in .env.local`);
    }

    // Fish's backend degrades transiently (5xx with "please retry", and
    // sometimes distorted prosody in the same window). Retry the transport
    // instead of failing the whole render item on a blip.
    const maxAttempts = Math.max(1, Math.min(5, Number(process.env.FISH_TTS_ATTEMPTS ?? 3)));
    let response: Response | null = null;
    let lastFailure = "";
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        response = await fetchTtsWithTimeout(`${FISH_BASE_URL}/v1/tts`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            text: params.text,
            reference_id: referenceId,
            // Higher temperature/top_p = more dynamic, less flat delivery
            // (operator: the voices sounded lifeless; 2026-07-20: Stewie
            // still reads flat, so voices get per-character overrides —
            // FISH_TTS_TEMPERATURE_STEWIE etc., keyed by the voice env name).
            temperature: Number(
              process.env[`FISH_TTS_TEMPERATURE_${params.voice.referenceEnvVar.replace(/_FISH_REFERENCE_ID$/, "")}`] ??
              process.env.FISH_TTS_TEMPERATURE ??
              (params.voice.referenceEnvVar.startsWith("STEWIE") ? 1.0 : 0.9),
            ),
            top_p: Number(
              process.env[`FISH_TTS_TOP_P_${params.voice.referenceEnvVar.replace(/_FISH_REFERENCE_ID$/, "")}`] ??
              process.env.FISH_TTS_TOP_P ??
              (params.voice.referenceEnvVar.startsWith("STEWIE") ? 0.95 : 0.9),
            ),
            prosody: {
              speed: params.voice.speed ?? 1.0,
              volume: 0.0,
            },
          }),
        }, "Fish Audio TTS");
      } catch (error) {
        lastFailure = error instanceof Error ? error.message : String(error);
        response = null;
      }
      if (response?.ok) break;
      if (response && response.status < 500) break;
      if (response) {
        // Consume the 5xx body exactly once and drop the response — the
        // error path below must never re-read an already-consumed body.
        lastFailure = `Fish Audio TTS failed (${response.status}): ${await response.text().catch(() => "")}`;
        response = null;
      }
      if (attempt + 1 < maxAttempts) {
        console.warn(`[tts] Fish attempt ${attempt + 1}/${maxAttempts} failed; retrying: ${lastFailure.slice(0, 160)}`);
        await new Promise((resolve) => setTimeout(resolve, 1_000 + attempt * 1_500));
      }
    }
    if (!response) {
      throw new Error(lastFailure || "Fish Audio TTS failed.");
    }
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Fish Audio TTS failed (${response.status}): ${body}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    return {
      audio: Buffer.from(arrayBuffer),
      words: null,
      timingSource: "none",
    };
  }

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    throw new Error("Missing ELEVENLABS_API_KEY in .env.local");
  }

  const timestampResponse = await fetchTtsWithTimeout(`${BASE_URL}/${params.voice.voiceId}/with-timestamps`, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      text: params.text,
      model_id: "eleven_multilingual_v2",
      voice_settings: {
        stability: 0.45,
        similarity_boost: 0.82,
        style: 0.22,
        use_speaker_boost: true,
      },
      apply_text_normalization: "on",
    }),
  }, "ElevenLabs timestamp TTS");

  if (timestampResponse.ok) {
    const data = (await timestampResponse.json()) as ElevenLabsTimestampResponse;
    if (data.audio_base64) {
      const audio = Buffer.from(data.audio_base64, "base64");
      const rawAlignment = data.alignment;
      const normalizedAlignment = data.normalized_alignment;
      const rawCharacters = rawAlignment?.characters ?? [];
      const rawStarts = rawAlignment?.character_start_times_seconds ?? [];
      const rawEnds = rawAlignment?.character_end_times_seconds ?? [];
      const useRawAlignment =
        rawCharacters.length > 0 &&
        rawStarts.length === rawCharacters.length &&
        rawEnds.length === rawCharacters.length;
      const alignment = useRawAlignment ? rawAlignment : normalizedAlignment;
      const alignmentText = useRawAlignment
        ? params.text
        : (alignment?.characters ?? []).join("");
      const words = alignment
        ? wordsFromCharacterAlignment(
            alignmentText,
            alignment.characters ?? [],
            alignment.character_start_times_seconds ?? [],
            alignment.character_end_times_seconds ?? [],
          )
        : [];
      return {
        audio,
        words: words.length > 0 ? words : null,
        timingSource: words.length > 0 ? "elevenlabs" : "none",
      };
    }
  } else {
    const body = await timestampResponse.text().catch(() => "");
    console.warn(
      `[elevenlabs] with-timestamps failed (${timestampResponse.status}); falling back to audio-only TTS: ${body}`,
    );
  }

  const response = await fetchTtsWithTimeout(`${BASE_URL}/${params.voice.voiceId}`, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({
      text: params.text,
      model_id: "eleven_multilingual_v2",
      voice_settings: {
        stability: 0.45,
        similarity_boost: 0.82,
        style: 0.22,
        use_speaker_boost: true,
      },
      apply_text_normalization: "on",
    }),
  }, "ElevenLabs audio TTS");

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`ElevenLabs TTS failed (${response.status}): ${body}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return {
    audio: Buffer.from(arrayBuffer),
    words: null,
    timingSource: "none",
  };
}

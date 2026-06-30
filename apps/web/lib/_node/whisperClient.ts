import { readFile } from "node:fs/promises";

import type { Word } from "@/lib/types";
import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { resolveOpenAIBaseUrl } from "@/lib/_node/openaiConfig";

type RawWord = { word: string; start: number; end: number };

type VerboseJsonResponse = {
  text?: string;
  words?: RawWord[];
  segments?: Array<{
    words?: RawWord[];
  }>;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 4,
): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, init);
      if (!response.ok && isRetryableStatus(response.status) && attempt < attempts) {
        await response.text().catch(() => "");
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt >= attempts) {
        break;
      }
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function getOpenAIApiKey(): string {
  const apiKey = process.env.OPENAI_API_KEY ?? process.env.VECTORENGINE_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY or VECTORENGINE_API_KEY in environment.");
  }

  return apiKey;
}

function extractRawWords(data: VerboseJsonResponse): RawWord[] {
  if (Array.isArray(data.words) && data.words.length > 0) {
    return data.words;
  }

  const rawWords: RawWord[] = [];
  if (Array.isArray(data.segments)) {
    for (const segment of data.segments) {
      if (Array.isArray(segment.words)) {
        rawWords.push(...segment.words);
      }
    }
  }

  return rawWords;
}

async function transcribeMp3Buffer(params: {
  mp3: Buffer;
  filename: string;
}): Promise<{ text: string; words: Word[] }> {
  await loadEnvFiles();
  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.mp3)], { type: "audio/mpeg" });
  form.append("file", blob, params.filename);
  form.append("model", "whisper-1");
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");

  const response = await fetchWithRetry(`${resolveOpenAIBaseUrl()}/audio/transcriptions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getOpenAIApiKey()}`,
    },
    body: form,
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Whisper transcription failed (${response.status}): ${body}`,
    );
  }

  const data = (await response.json()) as VerboseJsonResponse;
  const rawWords = extractRawWords(data);
  if (rawWords.length === 0) {
    throw new Error(
      "Whisper returned no word timestamps. Is the audio silent or corrupt? " +
        `Raw response keys: ${Object.keys(data).join(", ")}`,
    );
  }

  return {
    text: data.text ?? rawWords.map((word) => word.word).join(" "),
    words: rawWords.map((word) => ({
      text: word.word,
      start: word.start,
      end: word.end,
    })),
  };
}

export async function transcribeWords(mp3: Buffer): Promise<Word[]> {
  const result = await transcribeMp3Buffer({ mp3, filename: "segment.mp3" });
  return result.words;
}

export async function transcribeAudioFile(params: {
  filePath: string;
}): Promise<{ text: string; words: Word[] }> {
  const mp3 = await readFile(params.filePath);
  return transcribeMp3Buffer({
    mp3,
    filename: params.filePath.split(/[\\/]/).pop() || "audio.mp3",
  });
}

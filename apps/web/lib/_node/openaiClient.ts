import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { resolveOpenAIBaseUrl } from "@/lib/_node/openaiConfig";

const OPENAI_API_BASE = resolveOpenAIBaseUrl();
const DEFAULT_STRUCTURED_MODEL =
  process.env.OPENAI_STRUCTURED_MODEL ?? "gpt-4.1-mini";
const DEFAULT_TEXT_MODEL =
  process.env.OPENAI_SCRIPT_MODEL ??
  process.env.OPENAI_STRUCTURED_MODEL ??
  "gpt-4.1";
const DEFAULT_IMAGE_MODEL =
  process.env.OPENAI_IMAGE_GENERATION_MODEL ?? "gpt-image-2";
const FALLBACK_IMAGE_MODEL =
  process.env.OPENAI_IMAGE_GENERATION_FALLBACK_MODEL ?? "gpt-image-1-mini";
const DEFAULT_BROLL_MODEL =
  process.env.OPENAI_BROLL_MODEL ?? "gpt-5.5";
type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";
const REASONING_EFFORTS = new Set<string>([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
]);
const DEFAULT_BROLL_REASONING_EFFORT = parseReasoningEffort(
  process.env.OPENAI_BROLL_REASONING_EFFORT ?? process.env.OPENAI_BROLL_MODE,
) ?? "none";

type InputTextPart = {
  type: "input_text";
  text: string;
};

type InputImagePart = {
  type: "input_image";
  image_url: string;
};

type InputPart = InputTextPart | InputImagePart;

type ResponseOutput = {
  output?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
};

type StructuredOutputOptions = {
  prompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
  imageInputs?: Array<{
    label: string;
    dataUrl: string;
  }>;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
};

type TextOutputOptions = {
  prompt: string;
  system?: string;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
};

type VisionFrameInput = {
  frameId: string;
  timestampSec: number;
  dataUrl: string;
};

type VisionStructuredOutputOptions = Omit<StructuredOutputOptions, "imageInputs"> & {
  frames: VisionFrameInput[];
};

type ImageGenerationResponse = {
  data?: Array<{
    b64_json?: string;
  }>;
};

const GENERATED_DIR =
  process.env.GENERATED_DIR?.trim() ||
  path.join(/*turbopackIgnore: true*/ os.homedir(), "Movies", "InterviewPeterTool");
const OPENAI_USAGE_DIR = path.join(/*turbopackIgnore: true*/ GENERATED_DIR, "history");
const OPENAI_USAGE_LOG_PATH = path.join(
  /*turbopackIgnore: true*/ OPENAI_USAGE_DIR,
  "openai-usage.log",
);
const OPENAI_USAGE_GUARD_PATH = path.join(
  /*turbopackIgnore: true*/ OPENAI_USAGE_DIR,
  "openai-usage-guard.json",
);

type UsageCounterKind = "responses" | "images";

type UsageGuardState = {
  date: string;
  responses: number;
  images: number;
};

function parseLimit(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.floor(parsed));
}

function usageDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

async function readUsageGuardState(): Promise<UsageGuardState> {
  const today = usageDateKey();
  try {
    const raw = await readFile(OPENAI_USAGE_GUARD_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<UsageGuardState>;
    if (parsed.date === today) {
      return {
        date: today,
        responses: Number(parsed.responses ?? 0) || 0,
        images: Number(parsed.images ?? 0) || 0,
      };
    }
  } catch {
  }
  return { date: today, responses: 0, images: 0 };
}

async function claimUsageBudget(kind: UsageCounterKind, model: string): Promise<void> {
  const envName =
    kind === "images" ? "OPENAI_DAILY_IMAGE_LIMIT" : "OPENAI_DAILY_RESPONSES_LIMIT";
  const fallback = kind === "images" ? 40 : 300;
  const limit = parseLimit(process.env[envName], fallback);
  if (limit <= 0) return;

  await mkdir(OPENAI_USAGE_DIR, { recursive: true });
  const state = await readUsageGuardState();
  const next = { ...state, [kind]: state[kind] + 1 };
  await writeFile(OPENAI_USAGE_GUARD_PATH, JSON.stringify(next, null, 2));
  if (next[kind] > limit) {
    throw new Error(
      `OpenAI daily ${kind} limit reached (${next[kind]}/${limit}) before calling ${model}. ` +
        `Raise ${envName} only after checking spend.`,
    );
  }
}

async function recordOpenAIUsage(entry: {
  kind: "responses" | "image";
  model: string;
  status: "ok" | "error";
  schemaName?: string;
  usage?: ResponseOutput["usage"];
  note?: string;
}): Promise<void> {
  try {
    await mkdir(OPENAI_USAGE_DIR, { recursive: true });
    await appendFile(
      OPENAI_USAGE_LOG_PATH,
      `${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`,
    );
  } catch {
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function parseReasoningEffort(value: string | undefined): ReasoningEffort | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "minimal" || normalized === "instant") {
    return "none";
  }
  if (!normalized || !REASONING_EFFORTS.has(normalized)) {
    return null;
  }
  return normalized as ReasoningEffort;
}

function supportsReasoning(model: string): boolean {
  return /^(gpt-5|o\d|o-|o[1-9])/.test(model);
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
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY in environment.");
  }

  return apiKey;
}

function extractOutputText(payload: ResponseOutput): string {
  const texts =
    payload.output
      ?.flatMap((item) => item.content ?? [])
      .filter(
        (part) => part.type === "output_text" && typeof part.text === "string",
      )
      .map((part) => part.text ?? "") ?? [];

  return texts.join("").trim();
}

export async function openaiStructuredOutput<T>({
  prompt,
  schemaName,
  schema,
  imageInputs = [],
  model = DEFAULT_STRUCTURED_MODEL,
  maxOutputTokens = 1600,
  temperature = 0.2,
  reasoningEffort,
}: StructuredOutputOptions): Promise<T> {
  await claimUsageBudget("responses", model);
  const content: InputPart[] = [{ type: "input_text", text: prompt }];
  for (const image of imageInputs) {
    content.push({ type: "input_text", text: image.label });
    content.push({ type: "input_image", image_url: image.dataUrl });
  }

  const response = await fetchWithRetry(`${OPENAI_API_BASE}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getOpenAIApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: "user",
          content,
        },
      ],
      max_output_tokens: maxOutputTokens,
      temperature,
      ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
      text: {
        format: {
          type: "json_schema",
          name: schemaName,
          strict: true,
          schema,
        },
      },
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    await recordOpenAIUsage({
      kind: "responses",
      model,
      status: "error",
      schemaName,
      note: body.slice(0, 500),
    });
    throw new Error(`OpenAI Responses API failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as ResponseOutput;
  await recordOpenAIUsage({
    kind: "responses",
    model,
    status: "ok",
    schemaName,
    usage: payload.usage,
  });
  const text = extractOutputText(payload);
  if (!text) {
    throw new Error("OpenAI Responses API returned no structured text output.");
  }

  return JSON.parse(text) as T;
}

export async function openaiBrollStructuredOutput<T>(
  options: Omit<StructuredOutputOptions, "model" | "reasoningEffort"> & {
    model?: string;
    reasoningEffort?: ReasoningEffort;
  },
): Promise<T> {
  const model = options.model ?? DEFAULT_BROLL_MODEL;
  return openaiStructuredOutput<T>({
    ...options,
    model,
    reasoningEffort: supportsReasoning(model)
      ? options.reasoningEffort ?? DEFAULT_BROLL_REASONING_EFFORT
      : undefined,
  });
}

export async function openaiText({
  prompt,
  system,
  model = DEFAULT_TEXT_MODEL,
  maxOutputTokens = 3000,
  temperature = 0.7,
}: TextOutputOptions): Promise<string> {
  await claimUsageBudget("responses", model);
  const input = system
    ? [
        { role: "system", content: [{ type: "input_text", text: system }] },
        { role: "user", content: [{ type: "input_text", text: prompt }] },
      ]
    : [
        {
          role: "user",
          content: [{ type: "input_text", text: prompt }],
        },
      ];

  const response = await fetchWithRetry(`${OPENAI_API_BASE}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getOpenAIApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      input,
      max_output_tokens: maxOutputTokens,
      temperature,
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    await recordOpenAIUsage({
      kind: "responses",
      model,
      status: "error",
      schemaName: "text",
      note: body.slice(0, 500),
    });
    throw new Error(`OpenAI Responses API failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as ResponseOutput;
  await recordOpenAIUsage({
    kind: "responses",
    model,
    status: "ok",
    schemaName: "text",
    usage: payload.usage,
  });
  const text = extractOutputText(payload);
  if (!text) {
    throw new Error("OpenAI Responses API returned no text output.");
  }

  return text;
}

export async function openaiVisionStructuredOutput<T>({
  frames,
  prompt,
  ...options
}: VisionStructuredOutputOptions): Promise<T> {
  return openaiStructuredOutput<T>({
    ...options,
    prompt,
    imageInputs: frames.map((frame, index) => ({
      label:
        `Frame ${index + 1}\n` +
        `frameId: ${frame.frameId}\n` +
        `timestampSec: ${frame.timestampSec}`,
      dataUrl: frame.dataUrl,
    })),
  });
}

export async function generateImageWithOpenAI(prompt: string): Promise<Buffer> {
  const models = Array.from(new Set([DEFAULT_IMAGE_MODEL, FALLBACK_IMAGE_MODEL].filter(Boolean)));
  let lastErrorBody = "";

  for (const model of models) {
    await claimUsageBudget("images", model);
    const response = await fetchWithRetry(`${OPENAI_API_BASE}/images/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getOpenAIApiKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        prompt,
        quality: "low",
        size: "1024x1024",
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      await recordOpenAIUsage({
        kind: "image",
        model,
        status: "error",
        note: body.slice(0, 500),
      });
      lastErrorBody = `OpenAI image generation failed (${response.status}) using ${model}: ${body}`;
      const canTryFallback =
        model !== FALLBACK_IMAGE_MODEL &&
        response.status === 400 &&
        /\b(model|unsupported|not found|does not exist|invalid_model)\b/i.test(body);
      if (canTryFallback) {
        console.warn(`[openai] Image model ${model} unavailable; falling back to ${FALLBACK_IMAGE_MODEL}.`);
        continue;
      }
      throw new Error(lastErrorBody);
    }

    const payload = (await response.json()) as ImageGenerationResponse;
    await recordOpenAIUsage({
      kind: "image",
      model,
      status: "ok",
      note: "quality=low size=1024x1024",
    });
    const b64 = payload.data?.[0]?.b64_json;
    if (!b64) {
      throw new Error(`OpenAI image generation using ${model} returned no image payload.`);
    }

    return Buffer.from(b64, "base64");
  }

  throw new Error(lastErrorBody || "OpenAI image generation failed.");
}

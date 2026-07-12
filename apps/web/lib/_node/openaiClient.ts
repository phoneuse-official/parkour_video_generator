import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { resolveOpenAIBaseUrl } from "@/lib/_node/openaiConfig";
import { parseStructuredJsonText } from "@/lib/structuredOutput";

function defaultStructuredModel(): string {
  return process.env.OPENAI_STRUCTURED_MODEL ?? "gpt-4.1-mini";
}

function defaultTextModel(): string {
  return process.env.OPENAI_SCRIPT_MODEL ??
    process.env.OPENAI_STRUCTURED_MODEL ??
    "gpt-4.1";
}

function defaultImageModel(): string {
  return process.env.OPENAI_IMAGE_GENERATION_MODEL ?? "gpt-image-2";
}

function defaultImageEditModel(): string {
  return process.env.OPENAI_IMAGE_EDIT_MODEL ?? defaultImageModel();
}

function fallbackImageModel(): string {
  return process.env.OPENAI_IMAGE_GENERATION_FALLBACK_MODEL ?? defaultImageModel();
}

function defaultBrollModel(): string {
  return process.env.OPENAI_BROLL_MODEL ?? "gpt-5.5";
}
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
  timeoutMs?: number;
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

type OpenAIImageSize = "1024x1024" | "1536x1024" | "1024x1536" | "auto";

type ImageGenerationOptions = {
  size?: OpenAIImageSize;
};

export type ImageReferenceInput = {
  bytes: Buffer;
  mimeType: string;
  filename?: string;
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
const PROVIDER_UNAVAILABLE_COOLDOWN_MS = Math.max(
  30_000,
  Number(process.env.OPENAI_PROVIDER_UNAVAILABLE_COOLDOWN_MS ?? 10 * 60_000) || 10 * 60_000,
);
const RESPONSES_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.OPENAI_RESPONSES_TIMEOUT_MS ?? 90_000) || 90_000,
);
const BROLL_RESPONSES_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.OPENAI_BROLL_RESPONSE_TIMEOUT_MS ?? 45_000) || 45_000,
);
const IMAGE_GENERATION_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.OPENAI_IMAGE_GENERATION_TIMEOUT_MS ?? 150_000) || 150_000,
);
const IMAGE_EDIT_TIMEOUT_MS = Math.max(
  10_000,
  Number(
    process.env.OPENAI_HOOK_THUMBNAIL_EDIT_TIMEOUT_MS ??
      process.env.OPENAI_IMAGE_EDIT_TIMEOUT_MS ??
      75_000,
  ) || 75_000,
);

type UsageCounterKind = "responses" | "images";

type UsageGuardState = {
  date: string;
  responses: number;
  images: number;
};

type ProviderUnavailableRecord = {
  until: number;
  reason: string;
};

const unavailableProviderModels = new Map<string, ProviderUnavailableRecord>();
let unavailableCredentials: ProviderUnavailableRecord | null = null;
let providerEnvLoadPromise: Promise<void> | null = null;

async function ensureProviderEnvLoaded(): Promise<void> {
  providerEnvLoadPromise ??= loadEnvFiles();
  await providerEnvLoadPromise;
}

function openAIApiBase(): string {
  return resolveOpenAIBaseUrl();
}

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
  // Refuse WITHOUT incrementing: a blocked claim makes no API call, and
  // counting it would permanently inflate the day's tally (each subsequent
  // render attempt pushed the counter further past the limit).
  if (state[kind] >= limit) {
    throw new Error(
      `OpenAI daily ${kind} limit reached (${state[kind]}/${limit}) before calling ${model}. ` +
        `Raise ${envName} only after checking spend.`,
    );
  }
  const next = { ...state, [kind]: state[kind] + 1 };
  await writeFile(OPENAI_USAGE_GUARD_PATH, JSON.stringify(next, null, 2));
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

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || /\babort(ed)?\b/i.test(error.message))
  );
}

function responseTimeoutForSchema(schemaName: string): number {
  return /\bbroll\b|hook_thumbnail|thumbnail_review|candidate_choice/i.test(schemaName)
    ? BROLL_RESPONSES_TIMEOUT_MS
    : RESPONSES_TIMEOUT_MS;
}

function sanitizeProviderError(body: string): string {
  return body
    .replace(/sk-[A-Za-z0-9_-]+/g, "sk-***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 260);
}

function isCredentialFailure(status: number, body: string): boolean {
  return (
    status === 401 &&
    /\b(incorrect api key|invalid_api_key|invalid api key|unauthorized)\b/i.test(body)
  );
}

function isProviderUnavailableFailure(status: number, body: string): boolean {
  return (
    isCredentialFailure(status, body) ||
    /\bno available channel for model\b/i.test(body)
  );
}

/** Circuit breaker for a degraded image relay: when several image generations
 * time out back-to-back, the relay is effectively down. Stop paying 30-60s per
 * beat waiting for it — trip the same skip-cooldown so the rest of the batch
 * falls straight back to library b-roll, and auto-recover after the window. */
const IMAGE_TIMEOUT_TRIP_THRESHOLD = 2;
const IMAGE_TIMEOUT_COOLDOWN_MS = 3 * 60_000;
let consecutiveImageTimeouts = 0;

function noteImageTimeout(model: string): void {
  consecutiveImageTimeouts += 1;
  if (consecutiveImageTimeouts >= IMAGE_TIMEOUT_TRIP_THRESHOLD) {
    unavailableProviderModels.set(providerUnavailableKey("images", model), {
      until: Date.now() + IMAGE_TIMEOUT_COOLDOWN_MS,
      reason: `${consecutiveImageTimeouts} consecutive image-gen timeouts`,
    });
    console.warn(
      `[openai] image relay degraded (${consecutiveImageTimeouts} timeouts on ${model}); skipping AI images for ${Math.round(IMAGE_TIMEOUT_COOLDOWN_MS / 1000)}s, using library b-roll`,
    );
  }
}

function noteImageSuccess(): void {
  consecutiveImageTimeouts = 0;
}

/** Relay upstream is momentarily overloaded (not out of quota) — transient,
 * recovers on its own. Distinct from provider-unavailable so it does NOT
 * trigger the long skip-cooldown; the caller just falls back for this beat. */
function isUpstreamSaturation(status: number, body: string): boolean {
  return (
    (status === 429 || status >= 500) &&
    /上游负载已饱和|upstream.{0,20}saturat|group.{0,20}(load|saturat)|负载已饱和|please try again later/i.test(body)
  );
}

function providerUnavailableKey(kind: UsageCounterKind, model: string): string {
  return `${kind}:${model}`;
}

function rememberProviderUnavailable(
  kind: UsageCounterKind,
  model: string,
  status: number,
  body: string,
): void {
  if (!isProviderUnavailableFailure(status, body)) {
    return;
  }

  const reason = sanitizeProviderError(body) || `HTTP ${status}`;
  const record = {
    until: Date.now() + PROVIDER_UNAVAILABLE_COOLDOWN_MS,
    reason,
  };

  if (isCredentialFailure(status, body)) {
    const wasAvailable =
      !unavailableCredentials || unavailableCredentials.until <= Date.now();
    unavailableCredentials = record;
    if (wasAvailable) {
      console.warn(
        `[openai] Credentials unavailable; skipping OpenAI calls for ${Math.round(PROVIDER_UNAVAILABLE_COOLDOWN_MS / 1000)}s: ${reason}`,
      );
    }
    return;
  }

  const key = providerUnavailableKey(kind, model);
  const previous = unavailableProviderModels.get(key);
  unavailableProviderModels.set(key, record);
  if (!previous || previous.until <= Date.now()) {
    console.warn(
      `[openai] ${kind} model ${model} unavailable; skipping retries for ${Math.round(PROVIDER_UNAVAILABLE_COOLDOWN_MS / 1000)}s: ${reason}`,
    );
  }
}

function assertProviderAvailable(kind: UsageCounterKind, model: string): void {
  const now = Date.now();
  if (unavailableCredentials) {
    if (unavailableCredentials.until > now) {
      throw new Error(
        `OpenAI credentials unavailable; skipping ${kind} call to ${model}: ${unavailableCredentials.reason}`,
      );
    }
    unavailableCredentials = null;
  }

  const key = providerUnavailableKey(kind, model);
  const record = unavailableProviderModels.get(key);
  if (!record) {
    return;
  }
  if (record.until <= now) {
    unavailableProviderModels.delete(key);
    return;
  }

  throw new Error(
    `OpenAI ${kind} model ${model} unavailable; skipping call: ${record.reason}`,
  );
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
        const body = await response.clone().text().catch(() => "");
        if (isProviderUnavailableFailure(response.status, body)) {
          return response;
        }
        // Relay upstream saturation (429 "上游负载已饱和"): a slow retry-storm
        // here stalls the /api/generate request until the render batch aborts
        // it. Give it ONE short retry then bail to the caller's fallback
        // (library b-roll) so the batch keeps moving — no 10-min cooldown.
        if (isUpstreamSaturation(response.status, body)) {
          if (attempt >= 2) {
            return response;
          }
          await sleep(600);
          continue;
        }
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (isAbortError(error) || attempt >= attempts) {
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
  model,
  maxOutputTokens = 1600,
  temperature = 0.2,
  reasoningEffort,
}: StructuredOutputOptions): Promise<T> {
  await ensureProviderEnvLoaded();
  model ??= defaultStructuredModel();
  assertProviderAvailable("responses", model);
  await claimUsageBudget("responses", model);
  const content: InputPart[] = [{ type: "input_text", text: prompt }];
  for (const image of imageInputs) {
    content.push({ type: "input_text", text: image.label });
    content.push({ type: "input_image", image_url: image.dataUrl });
  }

  const timeoutMs = responseTimeoutForSchema(schemaName);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchWithRetry(`${openAIApiBase()}/responses`, {
      method: "POST",
      signal: controller.signal,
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
  } catch (error) {
    if (isAbortError(error)) {
      throw new Error(
        `OpenAI Responses API timed out after ${Math.round(timeoutMs / 1000)}s using ${model} for ${schemaName}.`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const body = await response.text();
    rememberProviderUnavailable("responses", model, response.status, body);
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
  const text = extractOutputText(payload);
  if (!text) {
    await recordOpenAIUsage({
      kind: "responses",
      model,
      status: "error",
      schemaName,
      usage: payload.usage,
      note: "Responses API returned no structured text output.",
    });
    throw new Error("OpenAI Responses API returned no structured text output.");
  }
  let parsed: T;
  try {
    parsed = parseStructuredJsonText<T>(text);
  } catch (error) {
    await recordOpenAIUsage({
      kind: "responses",
      model,
      status: "error",
      schemaName,
      usage: payload.usage,
      note: `Structured output JSON parse failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
    });
    throw error;
  }
  await recordOpenAIUsage({
    kind: "responses",
    model,
    status: "ok",
    schemaName,
    usage: payload.usage,
    note: /^```json[\t ]*\r?\n/i.test(text)
      ? "Accepted exact json-fence compatibility response."
      : undefined,
  });
  return parsed;
}

export async function openaiBrollStructuredOutput<T>(
  options: Omit<StructuredOutputOptions, "model" | "reasoningEffort"> & {
    model?: string;
    reasoningEffort?: ReasoningEffort;
  },
): Promise<T> {
  await ensureProviderEnvLoaded();
  const model = options.model ?? defaultBrollModel();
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
  model,
  maxOutputTokens = 3000,
  temperature = 0.7,
  timeoutMs = RESPONSES_TIMEOUT_MS,
}: TextOutputOptions): Promise<string> {
  await ensureProviderEnvLoaded();
  model ??= defaultTextModel();
  assertProviderAvailable("responses", model);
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

  const boundedTimeoutMs = Math.max(1_000, Math.min(timeoutMs, RESPONSES_TIMEOUT_MS));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), boundedTimeoutMs);
  let response: Response;
  try {
    response = await fetchWithRetry(`${openAIApiBase()}/responses`, {
      method: "POST",
      signal: controller.signal,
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
  } catch (error) {
    if (isAbortError(error)) {
      await recordOpenAIUsage({
        kind: "responses",
        model,
        status: "error",
        schemaName: "text",
        note: `timeout after ${boundedTimeoutMs}ms`,
      });
      throw new Error(
        `OpenAI Responses API timed out after ${Math.round(boundedTimeoutMs / 1000)}s using ${model} for text.`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const body = await response.text();
    rememberProviderUnavailable("responses", model, response.status, body);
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

export async function generateImageWithOpenAI(
  prompt: string,
  options: ImageGenerationOptions = {},
): Promise<Buffer> {
  await ensureProviderEnvLoaded();
  const fallbackModel = fallbackImageModel();
  const models = Array.from(new Set([defaultImageModel(), fallbackModel].filter(Boolean)));
  let lastErrorBody = "";
  const size = options.size ?? "1024x1024";

  for (const model of models) {
    try {
      assertProviderAvailable("images", model);
    } catch (error) {
      lastErrorBody = error instanceof Error ? error.message : String(error);
      continue;
    }
    await claimUsageBudget("images", model);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), IMAGE_GENERATION_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchWithRetry(`${openAIApiBase()}/images/generations`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${getOpenAIApiKey()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          prompt,
          quality: "low",
          size,
        }),
      });
    } catch (error) {
      if (isAbortError(error)) {
        noteImageTimeout(model);
        throw new Error(
          `OpenAI image generation timed out after ${Math.round(IMAGE_GENERATION_TIMEOUT_MS / 1000)}s using ${model}.`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const body = await response.text();
      rememberProviderUnavailable("images", model, response.status, body);
      await recordOpenAIUsage({
        kind: "image",
        model,
        status: "error",
        note: body.slice(0, 500),
      });
      lastErrorBody = `OpenAI image generation failed (${response.status}) using ${model}: ${body}`;
      const canTryFallback =
        model !== fallbackModel &&
        ((response.status === 400 &&
          /\b(model|unsupported|not found|does not exist|invalid_model)\b/i.test(body)) ||
          isProviderUnavailableFailure(response.status, body));
      if (canTryFallback) {
        console.warn(`[openai] Image model ${model} unavailable; falling back to ${fallbackModel}.`);
        continue;
      }
      throw new Error(lastErrorBody);
    }

    const payload = (await response.json()) as ImageGenerationResponse;
    noteImageSuccess();
    await recordOpenAIUsage({
      kind: "image",
      model,
      status: "ok",
      note: `quality=low size=${size}`,
    });
    const b64 = payload.data?.[0]?.b64_json;
    if (!b64) {
      throw new Error(`OpenAI image generation using ${model} returned no image payload.`);
    }

    return Buffer.from(b64, "base64");
  }

  throw new Error(lastErrorBody || "OpenAI image generation failed.");
}

export async function generateImageWithOpenAIReferences(params: {
  prompt: string;
  images: ImageReferenceInput[];
}): Promise<Buffer> {
  await ensureProviderEnvLoaded();
  if (params.images.length === 0) {
    return generateImageWithOpenAI(params.prompt);
  }

  const fallbackModel = fallbackImageModel();
  const models = Array.from(new Set([defaultImageEditModel(), fallbackModel].filter(Boolean)));
  let lastErrorBody = "";

  for (const model of models) {
    try {
      assertProviderAvailable("images", model);
    } catch (error) {
      lastErrorBody = error instanceof Error ? error.message : String(error);
      continue;
    }

    await claimUsageBudget("images", model);
    const form = new FormData();
    form.set("model", model);
    form.set("prompt", params.prompt);
    form.set("quality", process.env.OPENAI_HOOK_THUMBNAIL_QUALITY ?? "low");
    form.set("size", process.env.OPENAI_HOOK_THUMBNAIL_SIZE ?? "1536x1024");
    params.images.slice(0, 4).forEach((image, index) => {
      form.append(
        "image",
        new Blob([new Uint8Array(image.bytes)], { type: image.mimeType || "image/png" }),
        image.filename ?? `reference-${index + 1}.png`,
      );
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), IMAGE_EDIT_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchWithRetry(`${openAIApiBase()}/images/edits`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${getOpenAIApiKey()}`,
        },
        body: form,
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw new Error(
          `OpenAI image edit timed out after ${Math.round(IMAGE_EDIT_TIMEOUT_MS / 1000)}s using ${model}.`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const body = await response.text();
      rememberProviderUnavailable("images", model, response.status, body);
      await recordOpenAIUsage({
        kind: "image",
        model,
        status: "error",
        note: body.slice(0, 500),
      });
      lastErrorBody = `OpenAI image edit failed (${response.status}) using ${model}: ${body}`;
      const canTryFallback =
        model !== fallbackModel &&
        ((response.status === 400 &&
          /\b(model|unsupported|not found|does not exist|invalid_model|edits?)\b/i.test(body)) ||
          isProviderUnavailableFailure(response.status, body));
      if (canTryFallback) {
        console.warn(`[openai] Image edit model ${model} unavailable; falling back to ${fallbackModel}.`);
        continue;
      }
      throw new Error(lastErrorBody);
    }

    const payload = (await response.json()) as ImageGenerationResponse;
    await recordOpenAIUsage({
      kind: "image",
      model,
      status: "ok",
      note: `edit references=${Math.min(params.images.length, 4)} quality=${process.env.OPENAI_HOOK_THUMBNAIL_QUALITY ?? "low"}`,
    });
    const b64 = payload.data?.[0]?.b64_json;
    if (!b64) {
      throw new Error(`OpenAI image edit using ${model} returned no image payload.`);
    }

    return Buffer.from(b64, "base64");
  }

  throw new Error(lastErrorBody || "OpenAI image edit failed.");
}

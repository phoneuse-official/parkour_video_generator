const OFFICIAL_XAI_API_BASE = "https://api.x.ai/v1";

type EnvLike = Record<string, string | undefined>;

export function resolveXaiBaseUrl(env: EnvLike = process.env): string {
  const configured = env.XAI_BASE_URL?.trim() || env.OPENAI_BASE_URL?.trim();
  return (configured || OFFICIAL_XAI_API_BASE).replace(/\/+$/, "");
}

function defaultXaiScriptModel(): string {
  return process.env.XAI_SCRIPT_MODEL ?? "grok-4-1-fast-non-reasoning";
}

function fallbackXaiScriptModels(primaryModel: string): string[] {
  const configured = process.env.XAI_FALLBACK_MODELS?.split(",")
    .map((model) => model.trim())
    .filter(Boolean);
  const defaults = [
    "grok-4-1-fast-non-reasoning",
    "grok-4-fast-non-reasoning",
    "grok-3-mini",
    "grok-3",
  ];
  return Array.from(new Set([primaryModel, ...(configured?.length ? configured : defaults)]));
}

function xaiTimeoutMs(): number {
  const parsed = Number(process.env.XAI_API_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed >= 5000 ? parsed : 120_000;
}

type XaiChatMessage = {
  role: "system" | "user";
  content: string;
};

type XaiChatResponse = {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
};

type XaiTextOptions = {
  prompt: string;
  system?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
};

type XaiStructuredOutputOptions = {
  prompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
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
  attempts = 2,
): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), xaiTimeoutMs());
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timeout);
      if (!response.ok && isRetryableStatus(response.status) && attempt < attempts) {
        await response.text().catch(() => "");
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      return response;
    } catch (error) {
      clearTimeout(timeout);
      lastError = error;
      if (attempt >= attempts) {
        break;
      }
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function getXaiApiKey(): string {
  const apiKey = process.env.XAI_API_KEY ?? process.env.VECTORENGINE_API_KEY;
  if (!apiKey) {
    throw new Error("Missing XAI_API_KEY or VECTORENGINE_API_KEY in environment.");
  }

  return apiKey;
}

function extractMessageText(payload: XaiChatResponse): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content.trim();
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }
  return "";
}

export async function xaiText({
  prompt,
  system,
  model = defaultXaiScriptModel(),
  maxTokens = 3000,
  temperature = 0.8,
}: XaiTextOptions): Promise<string> {
  const messages: XaiChatMessage[] = [
    ...(system ? [{ role: "system" as const, content: system }] : []),
    { role: "user", content: prompt },
  ];
  let lastFailure = "";
  const apiBase = resolveXaiBaseUrl();

  for (const activeModel of fallbackXaiScriptModels(model)) {
    const response = await fetchWithRetry(`${apiBase}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getXaiApiKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: activeModel,
        messages,
        max_tokens: maxTokens,
        temperature,
        stream: false,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      lastFailure = `xAI Chat Completions API failed (${response.status}) with ${activeModel}: ${body}`;
      if (response.status === 401 || response.status === 403) {
        throw new Error(lastFailure);
      }
      continue;
    }

    const payload = (await response.json()) as XaiChatResponse;
    const text = extractMessageText(payload);
    if (text) {
      return text;
    }
    lastFailure = `xAI Chat Completions API returned no text output with ${activeModel}.`;
  }

  throw new Error(lastFailure || "xAI Chat Completions API returned no usable output.");
}

function parseJsonObject<T>(text: string): T {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end < start) {
    throw new Error("xAI structured output returned no JSON object.");
  }

  const slice = candidate.slice(start, end + 1);
  try {
    return JSON.parse(slice) as T;
  } catch (error) {
    const snippet = slice.length > 280 ? `${slice.slice(0, 280)}…` : slice;
    throw new Error(
      `xAI structured output was not valid JSON (${
        error instanceof Error ? error.message : String(error)
      }): ${snippet}`,
    );
  }
}

export async function xaiStructuredOutput<T>({
  prompt,
  schemaName,
  schema,
  model,
  maxOutputTokens = 1600,
  temperature = 0.2,
}: XaiStructuredOutputOptions): Promise<T> {
  const basePrompt = [
    prompt,
    "",
    `Return only a JSON object for schema "${schemaName}".`,
    "Do not include markdown, comments, prose, or extra keys.",
    "JSON schema:",
    JSON.stringify(schema),
  ].join("\n");

  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const text = await xaiText({
      prompt:
        attempt === 1
          ? basePrompt
          : [
              basePrompt,
              "",
              "Your previous response could not be parsed as JSON.",
              "Respond again with a single valid JSON object and nothing else.",
            ].join("\n"),
      system: "You are a strict JSON API. Return valid JSON only.",
      model,
      maxTokens: maxOutputTokens,
      temperature,
    });

    try {
      return parseJsonObject<T>(text);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("xAI structured output could not be parsed as JSON.");
}

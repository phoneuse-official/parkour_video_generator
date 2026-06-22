const OFFICIAL_ANTHROPIC_API_BASE = "https://api.anthropic.com/v1";
const DEFAULT_ANTHROPIC_MODEL =
  process.env.ANTHROPIC_SCRIPT_MODEL ?? "claude-sonnet-4-5";

type EnvLike = Record<string, string | undefined>;

type AnthropicTextBlock = {
  type: "text";
  text: string;
};

type AnthropicMessagesResponse = {
  content?: AnthropicTextBlock[];
};

type ClaudeTextOptions = {
  prompt: string;
  system?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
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
      if (error instanceof Error && error.name === "AbortError") {
        throw error;
      }
      if (attempt >= attempts) {
        break;
      }
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function getAnthropicApiKey(): string {
  const apiKey = process.env.ANTHROPIC_API_KEY ?? process.env.VECTORENGINE_API_KEY;
  if (!apiKey) {
    throw new Error("Missing ANTHROPIC_API_KEY or VECTORENGINE_API_KEY in environment.");
  }

  return apiKey;
}

export function resolveAnthropicMessagesUrl(env: EnvLike = process.env): string {
  const configured = env.ANTHROPIC_BASE_URL?.trim();
  const base = (configured || OFFICIAL_ANTHROPIC_API_BASE).replace(/\/+$/, "");
  return base.endsWith("/messages") ? base : `${base}/messages`;
}

export async function claudeText({
  prompt,
  system,
  model = DEFAULT_ANTHROPIC_MODEL,
  maxTokens = 3000,
  temperature = 0.8,
  timeoutMs,
}: ClaudeTextOptions): Promise<string> {
  const apiKey = getAnthropicApiKey();
  const controller = timeoutMs && timeoutMs > 0 ? new AbortController() : null;
  const timeout = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;
  const response = await fetchWithRetry(resolveAnthropicMessagesUrl(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    signal: controller?.signal,
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature,
      system,
      messages: [
        {
          role: "user",
          content: prompt,
        },
      ],
    }),
  }).finally(() => {
    if (timeout) {
      clearTimeout(timeout);
    }
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Anthropic Messages API failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as AnthropicMessagesResponse;
  const text =
    payload.content
      ?.filter((part): part is AnthropicTextBlock => part.type === "text")
      .map((part) => part.text)
      .join("")
      .trim() ?? "";

  if (!text) {
    throw new Error("Anthropic Messages API returned no text output.");
  }

  return text;
}

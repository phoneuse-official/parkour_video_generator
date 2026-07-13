import { parseStructuredJsonText } from "@/lib/structuredOutput";
import { claimOpenAIUsageBudget } from "@/lib/_node/openaiClient";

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
  stop_reason?: string | null;
};

type AnthropicMessageResult = {
  text: string;
  stopReason: string | null;
};

type ClaudeClientDeps = {
  apiKey?: string;
  messagesUrl?: string;
  fetch?: typeof fetch;
  claimUsage?: typeof claimOpenAIUsageBudget;
};

export type ClaudeThinkingConfig = {
  type: "disabled";
};

type ClaudeTextOptions = {
  prompt: string;
  system?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  requestAttempts?: number;
  thinking?: ClaudeThinkingConfig;
  outputSchema?: Record<string, unknown>;
  deps?: ClaudeClientDeps;
};

type ClaudeStructuredOutputOptions = Omit<ClaudeTextOptions, "outputSchema"> & {
  schemaName: string;
  schema: Record<string, unknown>;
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
  fetchImpl: typeof fetch = fetch,
  beforeAttempt?: () => Promise<void>,
): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    // Reserve the shared response budget immediately before every outbound
    // attempt. Retried HTTP requests are separately billable and must never
    // be hidden behind a single counter claim.
    await beforeAttempt?.();
    try {
      const response = await fetchImpl(url, init);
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

async function claudeMessage({
  prompt,
  system,
  model = DEFAULT_ANTHROPIC_MODEL,
  maxTokens = 3000,
  temperature = 0.8,
  timeoutMs,
  requestAttempts = 4,
  thinking,
  outputSchema,
  deps,
}: ClaudeTextOptions): Promise<AnthropicMessageResult> {
  const apiKey = deps?.apiKey ?? getAnthropicApiKey();
  // Exact Sonnet 5 rejects the non-default temperature used by older models.
  // Callers opt out of its default adaptive thinking only when their workload
  // needs the whole max_tokens budget for a bounded final response.
  const exactSonnet5 = model === "claude-sonnet-5";
  const controller = timeoutMs && timeoutMs > 0 ? new AbortController() : null;
  const timeout = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;
  try {
    const response = await fetchWithRetry(deps?.messagesUrl ?? resolveAnthropicMessagesUrl(), {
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
        ...(thinking ? { thinking } : {}),
        ...(!exactSonnet5 ? { temperature } : {}),
        system,
        messages: [
          {
            role: "user",
            content: prompt,
          },
        ],
        ...(outputSchema ? {
          output_config: {
            format: {
              type: "json_schema",
              schema: outputSchema,
            },
          },
        } : {}),
      }),
    }, Math.max(1, Math.floor(requestAttempts)), deps?.fetch ?? fetch, () =>
      (deps?.claimUsage ?? claimOpenAIUsageBudget)("responses", model));

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Anthropic Messages API failed (${response.status}): ${body}`);
    }

    // Keep the deadline armed until the entire body has been consumed. A
    // gateway can send headers and then stall; clearing at fetch() resolution
    // would leave a paid transient unit hung without an execution deadline.
    const payload = (await response.json()) as AnthropicMessagesResponse;
    const text =
      payload.content
        ?.filter((part): part is AnthropicTextBlock => part.type === "text")
        .map((part) => part.text)
        .join("")
        .trim() ?? "";

    return {
      text,
      stopReason: typeof payload.stop_reason === "string" ? payload.stop_reason : null,
    };
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

export async function claudeText(options: ClaudeTextOptions): Promise<string> {
  const result = await claudeMessage(options);
  if (!result.text) {
    throw new Error("Anthropic Messages API returned no text output.");
  }
  return result.text;
}

export function parseClaudeStructuredOutput<T>(text: string, schemaName: string): T {
  try {
    const value = parseStructuredJsonText<unknown>(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("root must be an object");
    }
    return value as T;
  } catch (error) {
    const trimmed = text.trim();
    const reason = error instanceof Error && error.message === "root must be an object"
      ? "JSON root must be an object"
      : trimmed.startsWith("```")
        ? "invalid or non-exact fenced JSON"
        : trimmed.startsWith("{")
          ? "malformed JSON object"
          : trimmed.startsWith("[")
            ? "JSON root must be an object"
            : "non-JSON text";
    throw new SyntaxError(
      `Anthropic structured output for ${schemaName} was not valid JSON: ${reason}`,
    );
  }
}

export function assertClaudeStructuredStopReason(
  stopReason: string | null,
  schemaName: string,
): void {
  if (stopReason === "refusal") {
    throw new Error(`Anthropic structured output for ${schemaName} stopped with refusal.`);
  }
  if (stopReason === "max_tokens") {
    throw new Error(`Anthropic structured output for ${schemaName} reached max_tokens.`);
  }
  if (stopReason && stopReason !== "end_turn" && stopReason !== "stop_sequence") {
    throw new Error(
      `Anthropic structured output for ${schemaName} stopped with unsupported reason ${stopReason}.`,
    );
  }
}

export async function claudeStructuredOutput<T>({
  schemaName,
  schema,
  system,
  ...options
}: ClaudeStructuredOutputOptions): Promise<T> {
  let result: AnthropicMessageResult;
  try {
    result = await claudeMessage({
      ...options,
      system: [
        system,
        "Return only one JSON object matching the supplied JSON schema exactly. Put the schema properties directly on the root object; never wrap the result in a schema-name key. Do not add markdown or commentary.",
      ].filter(Boolean).join("\n"),
      outputSchema: schema,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(
        `Anthropic Messages API timed out using ${options.model ?? DEFAULT_ANTHROPIC_MODEL} for ${schemaName}.`,
      );
    }
    throw error;
  }
  assertClaudeStructuredStopReason(result.stopReason, schemaName);
  if (!result.text) {
    throw new Error("Anthropic Messages API returned no text output.");
  }
  return parseClaudeStructuredOutput<T>(result.text, schemaName);
}

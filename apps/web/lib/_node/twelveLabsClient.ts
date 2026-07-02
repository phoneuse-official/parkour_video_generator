import { loadEnvFiles } from "@/lib/_node/loadEnv";
import {
  resolveTwelveLabsAnalyzeUrl,
  resolveTwelveLabsApiKey,
} from "@/lib/_node/twelveLabsConfig";

const ANALYZE_TIMEOUT_MS = 240_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
// A single retry bounds both worst-case latency and paid attempts per gate.
const RETRY_DELAYS_MS = [2_000];

export type TwelveLabsErrorKind = "not_configured" | "http" | "timeout" | "network" | "parse";

export class TwelveLabsError extends Error {
  readonly kind: TwelveLabsErrorKind;
  readonly status?: number;

  constructor(kind: TwelveLabsErrorKind, message: string, status?: number) {
    super(message);
    this.name = "TwelveLabsError";
    this.kind = kind;
    this.status = status;
  }
}

export type AnalyzeVideoParams = {
  videoBase64: string;
  prompt: string;
  model: string;
  /** JSON Schema (Draft 2020-12) the response must conform to. */
  responseSchema: Record<string, unknown>;
  temperature?: number;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
};

export type AnalyzeVideoResult = {
  /** Parsed JSON object matching the requested schema. */
  data: Record<string, unknown>;
  rawText: string;
  usage?: Record<string, unknown>;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Pegasus can wrap JSON in markdown fences or leading prose depending on the
 * model revision, so parse defensively instead of trusting raw output.
 */
export function parseAnalyzeJson(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const candidates = [unfenced];
  const firstBrace = unfenced.indexOf("{");
  const lastBrace = unfenced.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    // Salvages JSON surrounded by prose on either side, including responses
    // that start with the object but append trailing commentary.
    candidates.push(unfenced.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
    }
  }
  throw new TwelveLabsError("parse", `Twelve Labs analyze returned non-JSON output: ${trimmed.slice(0, 200)}`);
}

/**
 * Calls POST /analyze with an inline base64 video (Pegasus 1.5 requires no
 * pre-indexing). Retries transient HTTP failures, enforces a hard timeout,
 * and returns the schema-conformant JSON payload.
 */
export async function analyzeVideoWithTwelveLabs(
  params: AnalyzeVideoParams,
): Promise<AnalyzeVideoResult> {
  await loadEnvFiles();
  const apiKey = resolveTwelveLabsApiKey();
  if (!apiKey) {
    throw new TwelveLabsError("not_configured", "TWELVELABS_API_KEY is not set.");
  }
  const url = resolveTwelveLabsAnalyzeUrl();
  const doFetch = params.fetchImpl ?? fetch;
  const body = JSON.stringify({
    model_name: params.model,
    video: {
      type: "base64_string",
      base64_string: params.videoBase64,
    },
    prompt: params.prompt,
    temperature: params.temperature ?? 0.2,
    stream: false,
    max_tokens: params.maxTokens ?? 4_096,
    response_format: {
      type: "json_schema",
      json_schema: params.responseSchema,
    },
  });

  let lastError: TwelveLabsError | undefined;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      await sleep(RETRY_DELAYS_MS[attempt - 1]);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), ANALYZE_TIMEOUT_MS);
    try {
      const response = await doFetch(url, {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "Content-Type": "application/json",
        },
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        const error = new TwelveLabsError(
          "http",
          `Twelve Labs analyze failed with HTTP ${response.status}: ${detail}`,
          response.status,
        );
        if (RETRYABLE_STATUS.has(response.status)) {
          lastError = error;
          continue;
        }
        throw error;
      }
      const payload = (await response.json()) as {
        data?: unknown;
        finish_reason?: string;
        error?: unknown;
        usage?: Record<string, unknown>;
      };
      if (payload.error) {
        throw new TwelveLabsError("http", `Twelve Labs analyze returned an error payload: ${JSON.stringify(payload.error).slice(0, 300)}`);
      }
      if (payload.finish_reason === "length") {
        throw new TwelveLabsError(
          "parse",
          "Twelve Labs analyze response was truncated (finish_reason=length); raise max_tokens.",
        );
      }
      const rawText =
        typeof payload.data === "string" ? payload.data : JSON.stringify(payload.data ?? "");
      return {
        data: parseAnalyzeJson(rawText),
        rawText,
        usage: payload.usage,
      };
    } catch (error) {
      if (error instanceof TwelveLabsError) {
        throw error;
      }
      const isAbort = error instanceof Error && error.name === "AbortError";
      lastError = new TwelveLabsError(
        isAbort ? "timeout" : "network",
        `Twelve Labs analyze ${isAbort ? "timed out" : "network failure"}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError ?? new TwelveLabsError("network", "Twelve Labs analyze failed.");
}

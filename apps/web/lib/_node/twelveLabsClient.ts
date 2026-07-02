import { openAsBlob } from "node:fs";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import {
  resolveTwelveLabsAnalyzeUrl,
  resolveTwelveLabsApiKey,
  resolveTwelveLabsApiVersion,
  resolveTwelveLabsBaseUrl,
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

type RequestInitLike = {
  method: string;
  headers: Record<string, string>;
  body?: BodyInit;
  signal?: AbortSignal;
};

async function twelveLabsRequest(params: {
  path: string;
  method: "GET" | "POST";
  json?: Record<string, unknown>;
  form?: FormData;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<Record<string, unknown>> {
  await loadEnvFiles();
  const apiKey = resolveTwelveLabsApiKey();
  if (!apiKey) {
    throw new TwelveLabsError("not_configured", "TWELVELABS_API_KEY is not set.");
  }
  const url = `${resolveTwelveLabsBaseUrl()}/${resolveTwelveLabsApiVersion()}${params.path}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), params.timeoutMs ?? 120_000);
  try {
    const init: RequestInitLike = {
      method: params.method,
      headers: { "x-api-key": apiKey },
      signal: controller.signal,
    };
    if (params.json) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(params.json);
    } else if (params.form) {
      // Content-Type is set by fetch so the multipart boundary is correct.
      init.body = params.form;
    }
    const doFetch = params.fetchImpl ?? fetch;
    const response = await doFetch(url, init);
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new TwelveLabsError(
        "http",
        `Twelve Labs ${params.method} ${params.path} failed with HTTP ${response.status}: ${detail}`,
        response.status,
      );
    }
    return (await response.json().catch(() => ({}))) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof TwelveLabsError) {
      throw error;
    }
    const isAbort = error instanceof Error && error.name === "AbortError";
    throw new TwelveLabsError(
      isAbort ? "timeout" : "network",
      `Twelve Labs ${params.method} ${params.path} ${isAbort ? "timed out" : "network failure"}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  } finally {
    clearTimeout(timeout);
  }
}

/** Creates a Marengo index for B-roll search and returns its id. */
export async function createTwelveLabsIndex(params: {
  indexName: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const payload = await twelveLabsRequest({
    path: "/indexes",
    method: "POST",
    json: {
      index_name: params.indexName,
      models: [{ model_name: "marengo3.0", model_options: ["visual", "audio"] }],
    },
    fetchImpl: params.fetchImpl,
  });
  const id = payload._id;
  if (typeof id !== "string" || !id) {
    throw new TwelveLabsError("parse", `Twelve Labs index creation returned no _id: ${JSON.stringify(payload).slice(0, 200)}`);
  }
  return id;
}

export type VideoIndexingTask = {
  taskId: string;
  videoId?: string;
  status?: string;
};

/** Uploads a local video file into an index (multipart /tasks). */
export async function createVideoIndexingTask(params: {
  indexId: string;
  filePath: string;
  userMetadata?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<VideoIndexingTask> {
  const form = new FormData();
  form.set("index_id", params.indexId);
  form.set("video_file", await openAsBlob(params.filePath), params.filePath.split("/").pop() ?? "clip.mp4");
  if (params.userMetadata) {
    form.set("user_metadata", JSON.stringify(params.userMetadata));
  }
  const payload = await twelveLabsRequest({
    path: "/tasks",
    method: "POST",
    form,
    timeoutMs: 600_000,
    fetchImpl: params.fetchImpl,
  });
  const taskId = payload._id;
  if (typeof taskId !== "string" || !taskId) {
    throw new TwelveLabsError("parse", `Twelve Labs task creation returned no _id: ${JSON.stringify(payload).slice(0, 200)}`);
  }
  return {
    taskId,
    videoId: typeof payload.video_id === "string" ? payload.video_id : undefined,
  };
}

export async function getVideoIndexingTask(params: {
  taskId: string;
  fetchImpl?: typeof fetch;
}): Promise<VideoIndexingTask> {
  const payload = await twelveLabsRequest({
    path: `/tasks/${encodeURIComponent(params.taskId)}`,
    method: "GET",
    fetchImpl: params.fetchImpl,
  });
  return {
    taskId: params.taskId,
    videoId: typeof payload.video_id === "string" ? payload.video_id : undefined,
    status: typeof payload.status === "string" ? payload.status : undefined,
  };
}

export type TwelveLabsSearchHit = {
  videoId: string;
  startSec: number;
  endSec: number;
  /** Lower is more relevant when provided by the API. */
  rank?: number;
  score?: number;
  confidence?: string;
};

/** Semantic clip search over an indexed library (multipart /search). */
export async function searchTwelveLabsIndex(params: {
  indexId: string;
  queryText: string;
  pageLimit?: number;
  fetchImpl?: typeof fetch;
}): Promise<TwelveLabsSearchHit[]> {
  const form = new FormData();
  form.set("index_id", params.indexId);
  form.set("query_text", params.queryText);
  form.append("search_options", "visual");
  form.append("search_options", "audio");
  form.set("group_by", "clip");
  form.set("page_limit", String(Math.max(1, Math.min(50, params.pageLimit ?? 10))));
  const payload = await twelveLabsRequest({
    path: "/search",
    method: "POST",
    form,
    fetchImpl: params.fetchImpl,
  });
  const data = Array.isArray(payload.data) ? payload.data : [];
  return data
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => ({
      videoId: String(item.video_id ?? ""),
      startSec: Number.parseFloat(String(item.start ?? 0)) || 0,
      endSec: Number.parseFloat(String(item.end ?? 0)) || 0,
      rank: typeof item.rank === "number" ? item.rank : undefined,
      score: typeof item.score === "number" ? item.score : undefined,
      confidence: typeof item.confidence === "string" ? item.confidence : undefined,
    }))
    .filter((hit) => hit.videoId);
}

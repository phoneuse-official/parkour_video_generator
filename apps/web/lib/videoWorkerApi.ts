import type { VideoJob, VideoWorkerBootstrap } from "@parkourforge/shared";

import { workerProxyHeaders } from "@/lib/workerProxyAccess";

const DIRECT_VIDEO_WORKER_BASE =
  process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE || "http://localhost:8789";
const WORKER_PROXY_BASE = "/api/worker";

type BuildVideoWorkerUrlOptions = {
  isBrowser?: boolean;
  publicBase?: string;
  download?: boolean;
};

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function normalizePath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

function appendDownloadQuery(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}download=1`;
}

async function readResponseBody(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  if (!text) {
    return {};
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function responseErrorMessage(body: unknown, status: number, fallbackPrefix: string): string {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    for (const key of ["detail", "error", "message"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value;
      }
    }
  }
  if (typeof body === "string" && body.trim() && !body.trimStart().startsWith("<")) {
    return body.trim();
  }
  return `${fallbackPrefix} with HTTP ${status}`;
}

class UploadRequestError extends Error {
  status: number;
  fallbackAllowed: boolean;

  constructor(message: string, status: number, fallbackAllowed: boolean) {
    super(message);
    this.status = status;
    this.fallbackAllowed = fallbackAllowed;
  }
}

function hasReadableServerMessage(body: unknown): boolean {
  if (typeof body !== "object" || body === null) {
    return false;
  }
  const record = body as Record<string, unknown>;
  return ["error", "detail", "message"].some((key) => {
    const value = record[key];
    return typeof value === "string" && value.trim().length > 0;
  });
}

function allowsLocalUploadFallback(body: unknown, status: number, message: string): boolean {
  if (status < 500 || hasReadableServerMessage(body)) {
    return false;
  }
  return (
    typeof body === "string" ||
    message === "Internal Server Error" ||
    message === `Upload failed with HTTP ${status}`
  );
}

async function uploadFileTo(
  path: string,
  file: File,
  headers?: HeadersInit,
): Promise<unknown> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(path, {
    method: "POST",
    headers,
    body: form,
  });
  const body = await readResponseBody(res);
  if (!res.ok) {
    const message = responseErrorMessage(body, res.status, "Upload failed");
    throw new UploadRequestError(
      message,
      res.status,
      allowsLocalUploadFallback(body, res.status, message),
    );
  }
  return body;
}

export function buildVideoWorkerUrl(
  path: string,
  options: BuildVideoWorkerUrlOptions = {},
): string {
  const isBrowser =
    options.isBrowser ?? typeof window !== "undefined";
  const normalizedPath = normalizePath(path);

  if (isBrowser) {
    const proxiedPath = normalizedPath.startsWith("/api/worker/")
      ? normalizedPath.slice("/api/worker".length)
      : normalizedPath.startsWith("/api/")
        ? normalizedPath.slice("/api".length)
        : normalizedPath;
    const url = `${WORKER_PROXY_BASE}${proxiedPath}`;
    return options.download ? appendDownloadQuery(url) : url;
  }

  const base = normalizeBaseUrl(options.publicBase ?? DIRECT_VIDEO_WORKER_BASE);
  const url = `${base}${normalizedPath}`;
  return options.download ? appendDownloadQuery(url) : url;
}

export function buildBrowserVideoWorkerMediaUrl(path: string): string {
  const value = path.trim();
  if (!value || /^https?:\/\//i.test(value) || value.startsWith("data:")) {
    return value;
  }
  if (value.startsWith("/api/")) {
    return buildVideoWorkerUrl(value, { isBrowser: true });
  }
  return value;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = workerProxyHeaders(options?.headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(buildVideoWorkerUrl(path), {
    ...options,
    headers,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      body.detail || body.error || body.message || `HTTP ${res.status}`,
    );
  }
  return body as T;
}

export const videoWorkerApi = {
  baseUrl: buildVideoWorkerUrl(""),
  health: () => request<{ ok: boolean }>("/api/health"),
  bootstrap: () => request<VideoWorkerBootstrap>("/api/bootstrap"),
  preflightRemix: (payload: unknown) =>
    request<{
      ok: boolean;
      blockingIssues: string[];
      checks: Array<{
        id: string;
        label: string;
        ok: boolean;
        required: boolean;
        message: string;
      }>;
    }>("/api/remix/preflight", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  parseInstagram: (value: string) =>
    request<unknown>("/api/intake", {
      method: "POST",
      body: JSON.stringify({ value }),
    }),
  uploadVideo: async (file: File) => {
    try {
      return await uploadFileTo(
        buildVideoWorkerUrl("/api/intake/upload"),
        file,
        workerProxyHeaders(),
      );
    } catch (error) {
      if (!(error instanceof UploadRequestError) || !error.fallbackAllowed) {
        throw error;
      }
      return uploadFileTo("/api/local-upload", file);
    }
  },
  createJobs: (payload: unknown) =>
    request<{ jobs: VideoJob[] }>("/api/jobs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  retryJob: (jobId: string) =>
    request<VideoJob>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: "POST",
    }),
  stopJob: (jobId: string) =>
    request<VideoJob>(`/api/jobs/${encodeURIComponent(jobId)}/stop`, {
      method: "POST",
    }),
  deleteJob: (jobId: string) =>
    request<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
    }),
  getArtifacts: (jobId: string) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/artifacts`),
  batchVariants: (jobId: string, payload: unknown) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/batch-variants`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  fixSegments: (jobId: string, segments: unknown[]) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/fix-segments`, {
      method: "POST",
      body: JSON.stringify({ segments }),
    }),
  fixUi: (jobId: string) =>
    `${normalizeBaseUrl(DIRECT_VIDEO_WORKER_BASE)}/fix?job=${encodeURIComponent(jobId)}`,
  downloadJob: (jobId: string) =>
    buildVideoWorkerUrl(`/api/jobs/${encodeURIComponent(jobId)}/download`, {
      download: true,
    }),
};

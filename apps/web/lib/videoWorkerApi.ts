import { workerProxyHeaders } from "@/lib/workerProxyAccess";

const DIRECT_VIDEO_WORKER_BASE =
  process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE || "http://localhost:8789";
const WORKER_PROXY_BASE = "/api/worker";
/** Public origin of the render host (e.g. https://5.161.227.73.sslip.io).
 * Download links and media streams go straight there — piping multi-GB
 * bundles through the Vercel proxy hits function limits, and the old
 * isBrowser:false path baked localhost:8789 into deployed UIs. */
const PUBLIC_WORKER_ORIGIN =
  (process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE || "").trim().replace(/\/+$/, "");

type BuildVideoWorkerUrlOptions = {
  isBrowser?: boolean;
  publicBase?: string;
  download?: boolean;
  /** href/media URL (no CORS needs): prefer the public render-host origin. */
  publicDownload?: boolean;
};

type HardAd = {
  id: string;
  label: string;
  brand?: string;
  variant?: string;
  filename?: string;
  originalName?: string;
  videoUrl?: string;
  enabled: boolean;
  durationSec?: number;
  width?: number;
  height?: number;
  size?: number;
  createdAt?: string;
  updatedAt?: string;
};

type VideoJob = {
  id: string;
  title: string;
  status: "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED";
  phase: string;
  progress: number;
  renderEngine: "worker-ffmpeg" | "remotion";
  sourceType?: string;
  sourceLabel?: string;
  sourceRef?: string;
  originalPath?: string;
  workDir?: string;
  finalPath?: string;
  previewUrl?: string;
  outputLabel?: string;
  errorMessage?: string;
  selectedCharacterIds: string[];
  subtitleTemplateId: string;
  subtitlePosition: "bottom" | "center" | "safe" | "none";
  resolution: "1080x1920";
  projectMode: "growth" | "ad";
  scriptInputMode?: "topic" | "script" | "reference" | "remix";
  hardAdId?: string | null;
  parentJobId?: string;
  variantIndex?: number;
  createdAt: string;
  updatedAt: string;
};

type VideoWorkerBootstrap = {
  user: unknown;
  jobs: unknown[];
  sourceVideos?: unknown[];
  characters: unknown[];
  subtitleTemplates: unknown[];
  subtitlePositions: unknown[];
  projectModes: unknown[];
  videoStyles: unknown[];
  scriptInputOptions: unknown[];
  hardAds?: HardAd[];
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

async function uploadFormTo(
  path: string,
  form: FormData,
  headers?: HeadersInit,
): Promise<unknown> {
  const res = await fetch(path, {
    method: "POST",
    headers,
    body: form,
  });
  const body = await readResponseBody(res);
  if (!res.ok) {
    throw new UploadRequestError(
      responseErrorMessage(body, res.status, "Upload failed"),
      res.status,
      allowsLocalUploadFallback(body, res.status, responseErrorMessage(body, res.status, "Upload failed")),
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
    const base = options.publicDownload && PUBLIC_WORKER_ORIGIN
      ? `${PUBLIC_WORKER_ORIGIN}${WORKER_PROXY_BASE}`
      : WORKER_PROXY_BASE;
    const url = `${base}${proxiedPath}`;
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

async function localJsonRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(path, {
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
  createSoftAdLearningRun: (payload: unknown) =>
    request<{ ok: boolean; report: unknown }>("/api/soft-ad-learning/runs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listSoftAdLearningReports: () =>
    request<{ reports: unknown[] }>("/api/soft-ad-learning/reports"),
  getSoftAdLearningReport: (runId: string) =>
    request<{ report: unknown }>(
      `/api/soft-ad-learning/reports/${encodeURIComponent(runId)}`,
    ),
  approveSoftAdPatterns: (runId: string, payload: unknown) =>
    request<{ ok: boolean; approvedCount: number; library: unknown }>(
      `/api/soft-ad-learning/reports/${encodeURIComponent(runId)}/approve`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  visualReviewSoftAdPatterns: (runId: string, payload: unknown) =>
    request<{ ok: boolean; reviewedCount: number }>(
      `/api/soft-ad-learning/reports/${encodeURIComponent(runId)}/visual-review`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  rejectSoftAdPatterns: (runId: string, payload: unknown) =>
    request<{ ok: boolean; rejectedCount: number }>(
      `/api/soft-ad-learning/reports/${encodeURIComponent(runId)}/reject`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  listApprovedSoftAdPatterns: (options?: { includeRestricted?: boolean }) =>
    request<{ patterns: unknown[] }>(
      options?.includeRestricted
        ? "/api/soft-ad-learning/patterns?includeRestricted=true"
        : "/api/soft-ad-learning/patterns",
    ),
  listRestrictedSoftAdPatterns: () =>
    request<{ patterns: unknown[] }>("/api/soft-ad-learning/patterns/restricted"),
  retryJob: (jobId: string) =>
    request<VideoJob>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: "POST",
    }),
  stopJob: (jobId: string) =>
    request<VideoJob>(`/api/jobs/${encodeURIComponent(jobId)}/stop`, {
      method: "POST",
    }),
  batchJobAction: async (jobIds: string[], action: "pause" | "start") => {
    type BatchJobActionResponse = {
      ok: boolean;
      action: string;
      changed: string[];
      skipped: Array<{ id: string; reason: string }>;
      missing: string[];
      jobs?: VideoJob[];
    };

    try {
      return await request<BatchJobActionResponse>("/api/jobs/batch-action", {
        method: "POST",
        body: JSON.stringify({ jobIds, action }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/not found|method not allowed|HTTP 40[45]/i.test(message)) {
        throw error;
      }
    }

    const results = await Promise.allSettled(
      jobIds.map(async (jobId) => {
        if (action === "pause") {
          await request<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}/stop`, {
            method: "POST",
          });
        } else {
          await request<VideoJob>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
            method: "POST",
          });
        }
        return jobId;
      }),
    );

    return results.reduce<BatchJobActionResponse>(
      (summary, result, index) => {
        const jobId = jobIds[index];
        if (result.status === "fulfilled") {
          summary.changed.push(result.value);
        } else {
          const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
          if (/job not found|not found|HTTP 404/i.test(reason)) {
            summary.missing.push(jobId);
          } else {
            summary.skipped.push({ id: jobId, reason });
          }
        }
        return summary;
      },
      { ok: true, action, changed: [], skipped: [], missing: [] },
    );
  },
  deleteJob: (jobId: string) =>
    request<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
    }),
  cleanupJobCache: (jobId: string) =>
    request<{
      ok: boolean;
      storage: {
        ok?: boolean;
        skipped?: boolean;
        reason?: string;
        bytesRemoved?: number;
        filesRemoved?: number;
        dirsRemoved?: number;
      };
    }>(`/api/jobs/${encodeURIComponent(jobId)}/cleanup-cache`, {
      method: "POST",
    }),
  deleteJobs: async (jobIds: string[]) => {
    type DeleteJobsResponse = {
      ok: boolean;
      deleted: string[];
      skipped: Array<{ id: string; reason: string }>;
      missing: string[];
      jobs?: VideoJob[];
    };

    try {
      return await request<DeleteJobsResponse>("/api/jobs/batch-delete", {
        method: "POST",
        body: JSON.stringify({ jobIds }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/not found|method not allowed|HTTP 40[45]/i.test(message)) {
        throw error;
      }
    }

    const results = await Promise.allSettled(
      jobIds.map(async (jobId) => {
        await request<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}`, {
          method: "DELETE",
        });
        return jobId;
      }),
    );
    return results.reduce<DeleteJobsResponse>(
      (summary, result, index) => {
        const jobId = jobIds[index];
        if (result.status === "fulfilled") {
          summary.deleted.push(result.value);
        } else {
          const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
          if (/job not found|not found|HTTP 404/i.test(reason)) {
            summary.missing.push(jobId);
          } else {
            summary.skipped.push({ id: jobId, reason });
          }
        }
        return summary;
      },
      { ok: true, deleted: [], skipped: [], missing: [] },
    );
  },
  getArtifacts: (jobId: string) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/artifacts`),
  getHardAds: () => request<{ hardAds: HardAd[] }>("/api/hard-ads"),
  uploadHardAd: async (
    file: File,
    metadata: { label: string; brand?: string; variant?: string },
  ) => {
    const form = new FormData();
    form.append("file", file);
    form.append("label", metadata.label);
    form.append("brand", metadata.brand || "");
    form.append("variant", metadata.variant || "");
    try {
      return await uploadFormTo(
        buildVideoWorkerUrl("/api/hard-ads/upload", { isBrowser: false }),
        form,
      ) as { ok: boolean; hardAd: HardAd; hardAds: HardAd[] };
    } catch (error) {
      if (error instanceof UploadRequestError && !error.fallbackAllowed) {
        throw error;
      }
    }

    return uploadFormTo(
      buildVideoWorkerUrl("/api/hard-ads/upload"),
      form,
      workerProxyHeaders(),
    ) as Promise<{ ok: boolean; hardAd: HardAd; hardAds: HardAd[] }>;
  },
  updateHardAd: (adId: string, patch: Partial<Pick<HardAd, "label" | "brand" | "variant" | "enabled">>) =>
    request<{ ok: boolean; hardAd: HardAd; hardAds: HardAd[] }>(`/api/hard-ads/${encodeURIComponent(adId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteHardAd: (adId: string) =>
    request<{ ok: boolean; hardAds: HardAd[] }>(`/api/hard-ads/${encodeURIComponent(adId)}`, {
      method: "DELETE",
    }),
  batchVariants: (jobId: string, payload: unknown) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/batch-variants`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  renameJobParent: async (jobId: string, payload: { title: string; jobIds: string[] }) => {
    type RenameResponse = { ok: boolean; title: string; changed: string[]; missing: string[]; jobs: VideoJob[] };
    try {
      return await request<RenameResponse>(
        `/api/jobs/${encodeURIComponent(jobId)}/parent-title`,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/not found|method not allowed|HTTP 40[45]/i.test(message)) {
        throw error;
      }
    }
    return localJsonRequest<RenameResponse>("/api/remix/rename-parent", {
      method: "POST",
      body: JSON.stringify({ jobId, ...payload }),
    });
  },
  fixSegments: (jobId: string, segments: unknown[]) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/fix-segments`, {
      method: "POST",
      body: JSON.stringify({ segments }),
    }),
  fixUi: (jobId: string) =>
    // The fix editor is worker-served HTML — on deployed UIs link to the
    // public render host (nginx /fix), never the baked localhost base.
    `${PUBLIC_WORKER_ORIGIN || normalizeBaseUrl(DIRECT_VIDEO_WORKER_BASE)}/fix?job=${encodeURIComponent(jobId)}`,
  downloadJob: (jobId: string) =>
    buildVideoWorkerUrl(`/api/jobs/${encodeURIComponent(jobId)}/download`, {
      download: true,
      publicDownload: true,
    }),
  downloadJobBundle: (jobIds: string[], label: string) => {
    const params = new URLSearchParams();
    params.set("jobIds", jobIds.join(","));
    params.set("label", label);
    params.set("mode", "finals");
    return buildVideoWorkerUrl(`/api/jobs/download-bundle?${params.toString()}`, {
      publicDownload: true,
    });
  },
};

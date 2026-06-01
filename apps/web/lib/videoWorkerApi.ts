import type { VideoJob, VideoWorkerBootstrap } from "@parkourforge/shared";

const VIDEO_WORKER_BASE =
  process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE || "http://localhost:8789";

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${VIDEO_WORKER_BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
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
  baseUrl: VIDEO_WORKER_BASE,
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
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${VIDEO_WORKER_BASE}/api/intake/upload`, {
      method: "POST",
      body: form,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        body.detail || body.error || body.message || `HTTP ${res.status}`,
      );
    }
    return body as unknown;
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
    `${VIDEO_WORKER_BASE}/fix?job=${encodeURIComponent(jobId)}`,
  downloadJob: (jobId: string) =>
    `${VIDEO_WORKER_BASE}/api/jobs/${encodeURIComponent(jobId)}/download`,
};

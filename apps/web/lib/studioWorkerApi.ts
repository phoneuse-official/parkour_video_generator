export type ProjectXBootstrap = {
  ok?: boolean;
  characters?: unknown[];
  backgrounds?: unknown[];
  subtitleTemplates?: unknown[];
  projectModes?: unknown[];
  models?: Record<string, string>;
};

export type ProjectXScriptPlanRequest = {
  inputMode: "topic" | "script";
  topic?: string;
  scriptText?: string;
  projectMode?: "growth" | "ad";
  styleId?: string;
  durationId?: string;
  scriptIntent?: "auto" | "preserve";
};

export type ProjectXScriptPlanResponse = {
  ok?: boolean;
  model?: string;
  plan?: {
    topic?: string;
    scenes?: Array<Record<string, unknown>>;
    hook?: string;
    [key: string]: unknown;
  };
  scriptCritic?: Record<string, unknown>;
  error?: string;
  detail?: string;
};

const DEFAULT_PROJECTX_BASE = "http://127.0.0.1:8790";

function projectXBaseUrl() {
  return (
    process.env.NEXT_PUBLIC_PROJECTX_API_BASE?.trim() ||
    process.env.NEXT_PUBLIC_STUDIO_WORKER_BASE?.trim() ||
    DEFAULT_PROJECTX_BASE
  ).replace(/\/+$/, "");
}

async function projectXJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${projectXBaseUrl()}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    detail?: string;
  };
  if (!response.ok) {
    throw new Error(data.error ?? data.detail ?? `ProjectX HTTP ${response.status}`);
  }
  return data;
}

export const studioWorkerApi = {
  baseUrl: projectXBaseUrl,
  bootstrap: () => projectXJson<ProjectXBootstrap>("/api/bootstrap"),
  planScript: (request: ProjectXScriptPlanRequest) =>
    projectXJson<ProjectXScriptPlanResponse>("/api/script/plan", {
      method: "POST",
      body: JSON.stringify(request),
    }),
  listRenderJobs: (limit = 5) =>
    projectXJson<{ ok?: boolean; jobs?: unknown[] }>(`/api/render/jobs?limit=${limit}`),
};

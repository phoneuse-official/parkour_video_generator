const APIFY_BASE_URL = "https://api.apify.com/v2";
const DEFAULT_TIMEOUT_SEC = 180;
const DEFAULT_POLL_INTERVAL_MS = 2500;

type ApifyRunStatus =
  | "READY"
  | "RUNNING"
  | "SUCCEEDED"
  | "FAILED"
  | "TIMED-OUT"
  | "ABORTED";

type ApifyRunPayload = {
  data?: {
    id?: string;
    defaultDatasetId?: string;
    status?: ApifyRunStatus;
    statusMessage?: string;
  };
};

export type ApifyRunnerResult = {
  runId: string;
  datasetId: string;
  items: Record<string, unknown>[];
};

function getApifyToken(): string {
  const token = process.env.APIFY_API_TOKEN;
  if (!token) {
    throw new Error("Missing APIFY_API_TOKEN environment variable.");
  }

  return token;
}

function isTerminalFailure(status: ApifyRunStatus | undefined): boolean {
  return status === "FAILED" || status === "ABORTED" || status === "TIMED-OUT";
}

function actorPath(actorId: string): string {
  return actorId.trim().replace("/", "~");
}

async function fetchRun(runId: string): Promise<ApifyRunPayload["data"]> {
  const token = getApifyToken();
  const response = await fetch(`${APIFY_BASE_URL}/actor-runs/${runId}?token=${token}`);

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Apify run status fetch failed (${response.status}): ${body}`);
  }

  return ((await response.json()) as ApifyRunPayload).data;
}

export async function fetchApifyDatasetItems(
  datasetId: string,
): Promise<Record<string, unknown>[]> {
  const token = getApifyToken();
  const response = await fetch(
    `${APIFY_BASE_URL}/datasets/${datasetId}/items?token=${token}`,
  );

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Apify dataset fetch failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) {
    throw new Error("Apify dataset response was not an array.");
  }

  return payload as Record<string, unknown>[];
}

async function waitForRunCompletion(params: {
  runId: string;
  timeoutSec: number;
  pollIntervalMs: number;
}): Promise<ApifyRunPayload["data"]> {
  const deadline = Date.now() + params.timeoutSec * 1000;

  while (Date.now() < deadline) {
    const data = await fetchRun(params.runId);
    const status = data?.status;

    if (status === "SUCCEEDED") {
      return data;
    }

    if (isTerminalFailure(status)) {
      throw new Error(
        data?.statusMessage || `Apify actor did not succeed. Status: ${status}`,
      );
    }

    await new Promise((resolve) => setTimeout(resolve, params.pollIntervalMs));
  }

  throw new Error(`Timed out waiting for Apify run ${params.runId} to finish.`);
}

export async function runApifyActor(params: {
  actorId: string;
  input: unknown;
  timeoutSec?: number;
  pollIntervalMs?: number;
}): Promise<ApifyRunnerResult> {
  const token = getApifyToken();
  const timeoutSec = params.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const response = await fetch(
    `${APIFY_BASE_URL}/acts/${actorPath(params.actorId)}/runs?token=${token}&waitForFinish=1`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(params.input),
    },
  );

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Apify actor run failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as ApifyRunPayload;
  const runId = payload.data?.id;
  if (!runId) {
    throw new Error("Apify actor run did not return a run id.");
  }

  if (isTerminalFailure(payload.data?.status)) {
    throw new Error(
      payload.data?.statusMessage ||
        `Apify actor did not succeed. Status: ${payload.data?.status}`,
    );
  }

  const finalRun =
    payload.data?.status === "SUCCEEDED"
      ? payload.data
      : await waitForRunCompletion({ runId, timeoutSec, pollIntervalMs });

  const datasetId = finalRun?.defaultDatasetId ?? payload.data?.defaultDatasetId;
  if (!datasetId) {
    throw new Error("Apify actor run did not return a dataset id.");
  }

  return {
    runId,
    datasetId,
    items: await fetchApifyDatasetItems(datasetId),
  };
}

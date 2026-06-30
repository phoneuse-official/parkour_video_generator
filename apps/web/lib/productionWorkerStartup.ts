export const PRODUCTION_WORKER_START_TIMEOUT_MS = 30_000;

export type ProductionWorkerStartupInput = {
  currentStarting?: boolean;
  currentRuntime?: "sqlite" | "json-fallback" | "unknown";
  responseCount?: number;
  responseRuntime?: "sqlite" | "json-fallback" | "unknown";
  startRequestedAt?: number | null;
  now?: number;
};

export type ProductionWorkerStartupState = {
  count: number;
  runtime: "sqlite" | "json-fallback" | "unknown";
  starting: boolean;
  timedOut: boolean;
};

export function productionWorkerStartupState(
  input: ProductionWorkerStartupInput,
): ProductionWorkerStartupState {
  const count = input.responseCount ?? 0;
  const runtime = input.responseRuntime ?? input.currentRuntime ?? "unknown";
  if (count > 0) {
    return { count, runtime, starting: false, timedOut: false };
  }

  const elapsed = input.startRequestedAt && input.now
    ? input.now - input.startRequestedAt
    : 0;
  const timedOut = Boolean(
    input.currentStarting &&
    input.startRequestedAt &&
    elapsed >= PRODUCTION_WORKER_START_TIMEOUT_MS,
  );

  return {
    count,
    runtime,
    starting: Boolean(input.currentStarting && !timedOut),
    timedOut,
  };
}

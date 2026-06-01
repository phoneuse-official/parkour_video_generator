import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const DEFAULT_GENERATED_DIR = path.join(
  process.env.HOME ?? process.cwd(),
  "Movies",
  "InterviewPeterTool",
);
const GENERATED_DIR = process.env.GENERATED_DIR?.trim() || DEFAULT_GENERATED_DIR;
const HEARTBEAT_DIR = path.join(GENERATED_DIR, "history", "production-workers");
const WORKER_ID_PATTERN = /^[a-zA-Z0-9_.-]+$/;

export type ProductionWorkerHeartbeat = {
  workerId: string;
  pid: number;
  startedAt: string;
  updatedAt: string;
  baseUrl: string;
  concurrency: Record<string, number>;
};

function heartbeatPath(workerId: string): string {
  if (!WORKER_ID_PATTERN.test(workerId)) {
    throw new Error("Invalid production worker id.");
  }
  return path.join(HEARTBEAT_DIR, `${workerId}.json`);
}

export function writeProductionWorkerHeartbeat(heartbeat: ProductionWorkerHeartbeat): void {
  mkdirSync(HEARTBEAT_DIR, { recursive: true });
  writeFileSync(heartbeatPath(heartbeat.workerId), JSON.stringify(heartbeat, null, 2));
}

export function removeProductionWorkerHeartbeat(workerId: string): void {
  try {
    rmSync(heartbeatPath(workerId), { force: true });
  } catch {
    // Best-effort cleanup only.
  }
}

export function readActiveProductionWorkers(options: {
  nowMs?: number;
  maxAgeMs?: number;
} = {}): ProductionWorkerHeartbeat[] {
  if (!existsSync(HEARTBEAT_DIR)) {
    return [];
  }
  const nowMs = options.nowMs ?? Date.now();
  const maxAgeMs = options.maxAgeMs ?? 20_000;
  const active: ProductionWorkerHeartbeat[] = [];

  for (const filename of readdirSync(HEARTBEAT_DIR)) {
    if (!filename.endsWith(".json")) {
      continue;
    }
    const filePath = path.join(HEARTBEAT_DIR, filename);
    try {
      const heartbeat = JSON.parse(readFileSync(filePath, "utf8")) as ProductionWorkerHeartbeat;
      const updatedMs = new Date(heartbeat.updatedAt).getTime();
      if (Number.isFinite(updatedMs) && nowMs - updatedMs <= maxAgeMs) {
        active.push(heartbeat);
      } else {
        rmSync(filePath, { force: true });
      }
    } catch {
      rmSync(filePath, { force: true });
    }
  }

  return active.sort((left, right) => left.workerId.localeCompare(right.workerId));
}

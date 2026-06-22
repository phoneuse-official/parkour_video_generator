import "server-only";

import { spawn } from "node:child_process";
import path from "node:path";
import type { ChildProcess } from "node:child_process";

import { isLoopbackHostname } from "@/lib/workerProxyAccess";

function sameOrigin(origin: string, allowedOrigins: string[]): boolean {
  try {
    return allowedOrigins.includes(new URL(origin).origin);
  } catch {
    return false;
  }
}

export function productionWorkerStartAccessError(req: Request): string | null {
  const url = new URL(req.url);
  const host = req.headers.get("host") || url.host;
  if (!isLoopbackHostname(host)) {
    return "Production workers can only be started from a local host.";
  }

  const origin = req.headers.get("origin");
  const hostOrigin = `${url.protocol}//${host}`;
  if (origin && !sameOrigin(origin, [url.origin, hostOrigin])) {
    return "Cross-origin production worker start requests are blocked.";
  }

  return null;
}

export function productionWorkerBaseUrlForRequest(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("host") || url.host;
  return `${url.protocol}//${host}`;
}

export function productionWorkerStartCommand(repoRoot: string): {
  command: string;
  args: string[];
  cwd: string;
  label: string;
} {
  return {
    command: "pnpm",
    args: ["production:worker"],
    cwd: repoRoot,
    label: "pnpm production:worker",
  };
}

export function startProductionWorkerProcess(params: {
  repoRoot?: string;
  baseUrl: string;
  spawnProcess?: typeof spawn;
}): { pid: number | null; command: string } {
  const repoRoot = params.repoRoot ?? path.resolve(process.cwd(), "..", "..");
  const command = productionWorkerStartCommand(repoRoot);
  const spawnProcess = params.spawnProcess ?? spawn;
  const child = spawnProcess(command.command, command.args, {
    cwd: command.cwd,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      PRODUCTION_WORKER_BASE_URL: params.baseUrl,
    },
    stdio: "ignore",
  }) as ChildProcess;
  child.once("error", (error) => {
    console.error(
      `[production-worker] failed to start ${command.label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  if (!child.pid) {
    throw new Error(`Failed to start ${command.label}. Run it manually from ${command.cwd}.`);
  }
  child.unref();
  return { pid: child.pid, command: command.label };
}

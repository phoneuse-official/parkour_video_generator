import "server-only";

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import type { NeuralViralityReport } from "@/lib/neuralViralityTypes";

const execFileAsync = promisify(execFile);
export type { NeuralViralityReport };

export function isNeuralViralityEnabled(): boolean {
  const raw = process.env.NEURAL_VIRALITY_ENABLED;
  if (!raw) return true;
  return !/^(0|false|no|off|disabled)$/i.test(raw.trim());
}

function repoRoot(): string {
  return path.resolve(process.cwd(), "../..");
}

function projectXDir(): string {
  return path.join(repoRoot(), "services", "projectX");
}

function scoreScriptPath(): string {
  return path.join(projectXDir(), "scripts", "score_neural_virality.py");
}

function pythonPath(): string {
  if (process.env.NEURAL_VIRALITY_PYTHON) {
    return process.env.NEURAL_VIRALITY_PYTHON;
  }
  if (process.env.PROJECTX_PYTHON) {
    return process.env.PROJECTX_PYTHON;
  }
  const venvPython = path.join(repoRoot(), ".venv", "bin", "python");
  return existsSync(venvPython) ? venvPython : "python3";
}

function maxBufferBytes(): number {
  const parsed = Number(process.env.NEURAL_VIRALITY_MAX_BUFFER_BYTES ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16 * 1024 * 1024;
}

function timeoutMs(): number {
  const parsed = Number(process.env.NEURAL_VIRALITY_TIMEOUT_MS ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 8 * 60 * 1000;
}

export async function scoreRenderedVideoNeuralVirality(params: {
  videoPath: string;
  script?: string;
  metadata?: Record<string, unknown>;
  outputDir?: string;
}): Promise<NeuralViralityReport | undefined> {
  if (!isNeuralViralityEnabled()) {
    return undefined;
  }

  const args = [
    scoreScriptPath(),
    "--video",
    params.videoPath,
    "--script",
    params.script ?? "",
    "--metadata-json",
    JSON.stringify(params.metadata ?? {}),
  ];
  if (params.outputDir) {
    args.push("--output-dir", params.outputDir);
  }

  const { stdout } = await execFileAsync(pythonPath(), args, {
    cwd: projectXDir(),
    timeout: timeoutMs(),
    maxBuffer: maxBufferBytes(),
    env: {
      ...process.env,
      PYTHONPATH: projectXDir(),
    },
  });

  return JSON.parse(stdout) as NeuralViralityReport;
}

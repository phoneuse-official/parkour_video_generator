import "server-only";

import { createHash } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { isCompanyId } from "@/config/brand";
import { GENERATED_HISTORY_DIR, getGeneratedPropsPath } from "@/lib/generatedPaths";
import { sha256MediaFile, stableJsonSha256 } from "@/lib/exclusiveMediaIntegrity";
import { runTwelveLabsFinalGate } from "@/lib/twelveLabsFinalGate";
import type { MainCompositionInputProps, TwelveLabsGateReport } from "@/lib/types";

export type ExclusiveTwelveLabsSampleJob = {
  version: "exclusive-twelvelabs-sample-job-v1";
  id: string;
  companyId: string;
  variantId: string;
  scriptNumber: number;
  familyKey: string;
  batchKey: string;
  videoPath: string;
  videoSha256: string;
  compositionSidecarPath: string;
  sampleSidecarPath: string;
  reason: "family-head" | "stable-random";
  attempts: number;
  createdAt: string;
  notBefore?: string;
  lastError?: string;
};

function queueRoot(): string {
  return process.env.TWELVELABS_SAMPLE_QUEUE_DIR?.trim() ||
    path.join(GENERATED_HISTORY_DIR, "twelvelabs-samples");
}

type SampleQueueState = "pending" | "processing" | "completed" | "failed" | "seen";

function queueDir(state: SampleQueueState): string {
  return path.join(queueRoot(), state);
}

async function ensureQueueDirs(): Promise<void> {
  await Promise.all(
    (["pending", "processing", "completed", "failed", "seen"] as const)
      .map((state) => mkdir(queueDir(state), { recursive: true })),
  );
}

function sampleConfig(): { familyHead: number; rate: number } {
  const familyHead = Math.max(
    0,
    Math.min(5, Number.parseInt(process.env.TWELVELABS_SAMPLE_FAMILY_HEAD ?? "3", 10) || 0),
  );
  const parsedRate = Number.parseFloat(process.env.TWELVELABS_SAMPLE_RATE ?? "0.075");
  return {
    familyHead,
    rate: Number.isFinite(parsedRate) ? Math.max(0, Math.min(0.1, parsedRate)) : 0.075,
  };
}

function stableSampleSelected(key: string, rate: number): boolean {
  const bucket = Number.parseInt(createHash("sha256").update(key).digest("hex").slice(0, 8), 16) /
    0x1_0000_0000;
  return bucket < rate;
}

async function familySampleCount(companyId: string, familyKey: string): Promise<number> {
  let count = 0;
  const filenames = await readdir(queueDir("seen")).catch(() => []);
  for (const filename of filenames) {
    if (!filename.endsWith(".json")) continue;
    try {
      const job = JSON.parse(
        await readFile(path.join(queueDir("seen"), filename), "utf8"),
      ) as ExclusiveTwelveLabsSampleJob;
      if (job.companyId === companyId && job.familyKey === familyKey) count += 1;
    } catch {
    }
  }
  return count;
}

async function writeJobExclusively(job: ExclusiveTwelveLabsSampleJob): Promise<boolean> {
  const pendingPath = path.join(queueDir("pending"), `${job.id}.json`);
  const seenPath = path.join(queueDir("seen"), `${job.id}.json`);
  const tempPath = path.join(queueRoot(), `.${job.id}.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tempPath, JSON.stringify(job, null, 2), "utf8");
  let pendingCreated = false;
  try {
    await link(tempPath, pendingPath);
    pendingCreated = true;
    try {
      await link(tempPath, seenPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        await unlink(pendingPath).catch(() => {});
        return false;
      }
      await unlink(pendingPath).catch(() => {});
      throw error;
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    if (pendingCreated) await unlink(pendingPath).catch(() => {});
    throw error;
  } finally {
    await unlink(tempPath).catch(() => {});
  }
}

/** Cheap, idempotent enqueue performed after deterministic delivery
 * authority exists. It never runs Twelve Labs and never changes delivery
 * readiness. */
export async function enqueueExclusiveTwelveLabsSample(params: {
  companyId: string;
  variantId: string;
  scriptNumber: number;
  familyKey: string;
  batchKey: string;
  videoPath: string;
  videoSha256: string;
  compositionSidecarPath: string;
}): Promise<{ enqueued: boolean; reason?: ExclusiveTwelveLabsSampleJob["reason"] }> {
  if (process.env.TWELVELABS_SAMPLING_ENABLED === "0") return { enqueued: false };
  await ensureQueueDirs();
  const config = sampleConfig();
  const familyKey = params.familyKey.trim() || "unclassified";
  const familyHeadSelected = config.familyHead > 0 &&
    await familySampleCount(params.companyId, familyKey) < config.familyHead;
  const randomSelected = stableSampleSelected(
    `${params.companyId}:${params.batchKey}:${params.variantId}`,
    config.rate,
  );
  if (!familyHeadSelected && !randomSelected) return { enqueued: false };
  const reason: ExclusiveTwelveLabsSampleJob["reason"] = familyHeadSelected
    ? "family-head"
    : "stable-random";
  const id = createHash("sha256")
    .update(`${params.companyId}\0${params.variantId}\0${params.videoSha256}`)
    .digest("hex");
  const job: ExclusiveTwelveLabsSampleJob = {
    version: "exclusive-twelvelabs-sample-job-v1",
    id,
    companyId: params.companyId,
    variantId: params.variantId,
    scriptNumber: params.scriptNumber,
    familyKey,
    batchKey: params.batchKey,
    videoPath: params.videoPath,
    videoSha256: params.videoSha256,
    compositionSidecarPath: params.compositionSidecarPath,
    sampleSidecarPath: params.videoPath.replace(/\.mp4$/i, ".twelvelabs-sample.json"),
    reason,
    attempts: 0,
    createdAt: new Date().toISOString(),
  };
  return { enqueued: await writeJobExclusively(job), reason };
}

async function recoverExpiredLeases(now: number): Promise<void> {
  const leaseMs = Math.max(
    60_000,
    Number.parseInt(process.env.TWELVELABS_SAMPLE_LEASE_MS ?? "1800000", 10) || 1_800_000,
  );
  const filenames = await readdir(queueDir("processing")).catch(() => []);
  for (const filename of filenames.filter((item) => item.endsWith(".json"))) {
    const processingPath = path.join(queueDir("processing"), filename);
    const info = await stat(processingPath).catch(() => null);
    if (info && now - info.mtimeMs > leaseMs) {
      await rename(processingPath, path.join(queueDir("pending"), filename)).catch(() => {});
    }
  }
}

async function claimOneJob(): Promise<{
  job: ExclusiveTwelveLabsSampleJob;
  processingPath: string;
} | null> {
  await ensureQueueDirs();
  const now = Date.now();
  await recoverExpiredLeases(now);
  const filenames = (await readdir(queueDir("pending")))
    .filter((item) => item.endsWith(".json"))
    .sort();
  for (const filename of filenames) {
    const pendingPath = path.join(queueDir("pending"), filename);
    let job: ExclusiveTwelveLabsSampleJob;
    try {
      job = JSON.parse(await readFile(pendingPath, "utf8")) as ExclusiveTwelveLabsSampleJob;
    } catch {
      await rename(pendingPath, path.join(queueDir("failed"), filename)).catch(() => {});
      continue;
    }
    if (job.notBefore && Date.parse(job.notBefore) > now) continue;
    const processingPath = path.join(queueDir("processing"), filename);
    try {
      await rename(pendingPath, processingPath);
      // Repair the tiny crash window between publishing a pending job and
      // creating its permanent idempotency marker.
      await link(
        processingPath,
        path.join(queueDir("seen"), filename),
      ).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
      return { job, processingPath };
    } catch {
    }
  }
  return null;
}

async function moveJob(
  job: ExclusiveTwelveLabsSampleJob,
  processingPath: string,
  state: "pending" | "completed" | "failed",
): Promise<void> {
  await writeFile(processingPath, JSON.stringify(job, null, 2), "utf8");
  await rename(processingPath, path.join(queueDir(state), path.basename(processingPath)));
}

export async function processOneExclusiveTwelveLabsSample(): Promise<{
  processed: boolean;
  job?: ExclusiveTwelveLabsSampleJob;
  report?: TwelveLabsGateReport;
}> {
  const claimed = await claimOneJob();
  if (!claimed) return { processed: false };
  const { job, processingPath } = claimed;
  try {
    const digest = await sha256MediaFile(job.videoPath);
    if (digest.sha256 !== job.videoSha256) {
      throw new Error("render bytes changed after deterministic sample enqueue");
    }
    const composition = JSON.parse(
      await readFile(job.compositionSidecarPath, "utf8"),
    ) as {
      speedDeterministicReady?: boolean;
      mediaIntegrity?: {
        propsSha256?: string;
        finalVideo?: { sha256?: string };
      };
    };
    if (
      composition.speedDeterministicReady !== true ||
      composition.mediaIntegrity?.finalVideo?.sha256 !== job.videoSha256
    ) {
      throw new Error("sample job is not backed by the current deterministic composition authority");
    }
    const propsRaw = await readFile(
      getGeneratedPropsPath(job.companyId, job.variantId),
      "utf8",
    ).catch(() => "");
    let inputProps: MainCompositionInputProps | undefined;
    if (propsRaw) {
      inputProps = JSON.parse(propsRaw) as MainCompositionInputProps;
    }
    if (!inputProps) {
      throw new Error("sample props are missing");
    }
    if (
      stableJsonSha256(inputProps) !== composition.mediaIntegrity?.propsSha256
    ) {
      throw new Error("sample props changed after deterministic sample enqueue");
    }
    if (!isCompanyId(job.companyId)) {
      throw new Error(`unsupported sample company id: ${job.companyId}`);
    }
    const report = await runTwelveLabsFinalGate({
      companyId: job.companyId,
      variantId: job.variantId,
      videoPath: job.videoPath,
      inputProps,
      force: true,
      outputSidecarPath: job.sampleSidecarPath,
    });
    job.attempts += 1;
    if (report.status === "completed") {
      await moveJob(job, processingPath, "completed");
    } else if (job.attempts < 4 && report.reason === "daily_budget_exhausted") {
      job.notBefore = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      job.lastError = report.reason;
      await moveJob(job, processingPath, "pending");
    } else if (job.attempts < 4 && report.status === "error") {
      job.notBefore = new Date(Date.now() + job.attempts * 15 * 60 * 1000).toISOString();
      job.lastError = report.reason;
      await moveJob(job, processingPath, "pending");
    } else {
      job.lastError = report.reason ?? report.status;
      await moveJob(job, processingPath, "failed");
    }
    return { processed: true, job, report };
  } catch (error) {
    job.attempts += 1;
    job.lastError = error instanceof Error ? error.message : String(error);
    await moveJob(job, processingPath, "failed");
    return { processed: true, job };
  }
}

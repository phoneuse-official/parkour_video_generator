import type { CompanyId } from "@/config/brand";
import { emptyProductionQueue } from "@/lib/productionQueue";

export type AutoProduceMode = "fast" | "quality";

export type AutoProduceProgress = {
  stage:
    | "scan"
    | "queue"
    | "candidate"
    | "script"
    | "generate"
    | "render"
    | "skip"
    | "error"
    | "done";
  message: string;
  progress?: number;
};

export type AutoProduceResult = {
  startedAt: string;
  finishedAt: string;
  companyId: CompanyId;
  scanned: boolean;
  considered: number;
  rendered: unknown[];
  skipped: Array<{ candidateId: string; reason: string; stage?: string }>;
  errors: Array<{ candidateId?: string; stage: string; message: string }>;
  queueDepths: ReturnType<typeof emptyProductionQueue>;
};

export async function runAutoProduce(options: {
  baseUrl: string;
  companyId: CompanyId;
  limit?: number;
  variantsPerCandidate?: number;
  scanFirst?: boolean;
  renderQuality?: "draft" | "final";
  productionMode?: AutoProduceMode;
  onProgress?: (event: AutoProduceProgress) => void | Promise<void>;
}): Promise<AutoProduceResult> {
  const startedAt = new Date().toISOString();
  const errors: AutoProduceResult["errors"] = [];
  const send = async (event: AutoProduceProgress) => {
    await options.onProgress?.(event);
  };

  await send({ stage: "queue", message: "Reading local discovery queue.", progress: 0.1 });

  let considered = 0;
  try {
    if (options.scanFirst) {
      await send({ stage: "scan", message: "Scan requested; using local v1 scan.", progress: 0.2 });
      await fetch(`${options.baseUrl}/api/discovery/scan`, { method: "POST" });
    }
    const response = await fetch(
      `${options.baseUrl}/api/discovery/queue?company=${options.companyId}&status=new&limit=${options.limit ?? 3}`,
      { cache: "no-store" },
    );
    if (response.ok) {
      const payload = (await response.json()) as { entries?: unknown[] };
      considered = payload.entries?.length ?? 0;
    } else {
      errors.push({ stage: "queue", message: `Queue API returned HTTP ${response.status}` });
    }
  } catch (error) {
    errors.push({
      stage: "queue",
      message: error instanceof Error ? error.message : String(error),
    });
  }

  await send({ stage: "done", message: "Auto-produce dry run complete.", progress: 1 });
  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    companyId: options.companyId,
    scanned: Boolean(options.scanFirst),
    considered,
    rendered: [],
    skipped:
      considered === 0
        ? [{ candidateId: "none", reason: "No configured discovery candidates.", stage: "source" }]
        : [],
    errors: options.scanFirst ? errors : [],
    queueDepths: emptyProductionQueue(options.companyId),
  };
}

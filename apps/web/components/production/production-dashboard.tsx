"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ProductionControls,
  type ProductionJobClient,
  type ProductionSettings,
} from "@/components/production/production-controls";
import { QueueDepths } from "@/components/production/queue-depths";
import { RecentActivity } from "@/components/production/recent-activity";
import {
  WorkerStatus,
  type ProductionWorkerStatus,
  type VideoWorkerStatus,
} from "@/components/production/worker-status";
import { DEFAULT_COMPANY_ID } from "@/config/brand";
import { productionWorkerStartupState } from "@/lib/productionWorkerStartup";
import { videoWorkerApi } from "@/lib/videoWorkerApi";

type Daily100Response = {
  job?: ProductionJobClient | null;
  error?: string;
};

type ProductionWorkersResponse = ProductionWorkerStatus & {
  error?: string;
  message?: string;
  started?: boolean;
};

const DEFAULT_SETTINGS: ProductionSettings = {
  companyId: DEFAULT_COMPANY_ID,
  targetVideos: 210,
  batchSize: 5,
  maxBatches: 50,
  productionMode: "growth",
  renderQuality: "draft",
  scanFirst: true,
};

async function parseDaily100Response(response: Response): Promise<ProductionJobClient | null> {
  const data = (await response.json().catch(() => ({}))) as Daily100Response;
  if (!response.ok) {
    throw new Error(data.error ?? `Daily100 returned HTTP ${response.status}.`);
  }
  return data.job ?? null;
}

export function ProductionDashboard() {
  const [settings, setSettings] = useState<ProductionSettings>(DEFAULT_SETTINGS);
  const [job, setJob] = useState<ProductionJobClient | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workerStarting, setWorkerStarting] = useState(false);
  const [workerStartRequestedAt, setWorkerStartRequestedAt] = useState<number | null>(null);
  const [videoWorkerStatus, setVideoWorkerStatus] = useState<VideoWorkerStatus>("checking");
  const [productionWorkerStatus, setProductionWorkerStatus] = useState<ProductionWorkerStatus>({
    count: 0,
    runtime: "unknown",
  });

  const refreshVideoWorker = useCallback(async () => {
    setVideoWorkerStatus("checking");
    try {
      const health = await videoWorkerApi.health();
      setVideoWorkerStatus(health.ok ? "online" : "offline");
    } catch {
      setVideoWorkerStatus("offline");
    }
  }, []);

  const refresh = useCallback(async (options: { showLoading?: boolean } = {}) => {
    const showLoading = options.showLoading ?? true;
    if (showLoading) {
      setLoading(true);
    }
    setError(null);
    try {
      void refreshVideoWorker();
      void fetch("/api/production/workers", { cache: "no-store" })
        .then(async (response) => {
          const data = (await response.json().catch(() => ({}))) as ProductionWorkersResponse;
          if (!response.ok) {
            throw new Error(data.error ?? `Production worker status returned HTTP ${response.status}.`);
          }
          return data;
        })
        .then((data: ProductionWorkersResponse) => {
          setProductionWorkerStatus((current) => {
            const next = productionWorkerStartupState({
              currentStarting: current.starting,
              currentRuntime: current.runtime,
              responseCount: data.count,
              responseRuntime: data.runtime,
              startRequestedAt: workerStartRequestedAt,
              now: Date.now(),
            });
            if (next.count > 0 || next.timedOut) {
              setWorkerStartRequestedAt(null);
            }
            if (next.timedOut) {
              setError("Production worker did not heartbeat within 30 seconds. Check the terminal or run `pnpm production:worker` manually.");
            }
            return {
              count: next.count,
              runtime: next.runtime,
              starting: next.starting,
              error: undefined,
            };
          });
        })
        .catch((err) => {
          setProductionWorkerStatus({
            count: 0,
            runtime: "unknown",
            error: err instanceof Error ? err.message : String(err),
          });
        });
      const response = await fetch("/api/production/daily100", { cache: "no-store" });
      setJob(await parseDaily100Response(response));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (showLoading) {
        setLoading(false);
      }
    }
  }, [refreshVideoWorker, workerStartRequestedAt]);

  const postAction = useCallback(
    async (body: Record<string, unknown>) => {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch("/api/production/daily100", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        setJob(await parseDaily100Response(response));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const startProductionWorker = useCallback(async () => {
    setWorkerStarting(true);
    const requestedAt = Date.now();
    setWorkerStartRequestedAt(requestedAt);
    setError(null);
    let keepStartingUntilRefresh = false;
    try {
      const response = await fetch("/api/production/workers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = (await response.json().catch(() => ({}))) as ProductionWorkersResponse;
      if (!response.ok) {
        throw new Error(data.error ?? `Production worker start returned HTTP ${response.status}.`);
      }
      if (typeof data.count === "number" || data.runtime) {
        setProductionWorkerStatus({
          count: data.count ?? 0,
          runtime: data.runtime ?? "unknown",
          starting: data.started === true && (data.count ?? 0) === 0,
        });
        if ((data.count ?? 0) > 0 || data.started !== true) {
          setWorkerStartRequestedAt(null);
        }
      }
      keepStartingUntilRefresh = true;
      window.setTimeout(() => {
        setWorkerStarting(false);
        void refresh({ showLoading: false });
      }, 2500);
    } catch (err) {
      setWorkerStartRequestedAt(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!keepStartingUntilRefresh) {
        setWorkerStarting(false);
      }
    }
  }, [refresh]);

  useEffect(() => {
    void refresh({ showLoading: true });
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refresh({ showLoading: false });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return (
    <>
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.08fr)_minmax(19rem,0.82fr)]">
        <ProductionControls
          job={job}
          productionWorkerStatus={productionWorkerStatus}
          settings={settings}
          loading={loading}
          workerStarting={workerStarting}
          error={error}
          onSettingsChange={setSettings}
          onRefresh={() => void refresh({ showLoading: true })}
          onStart={() => postAction(settings)}
          onStartProductionWorker={startProductionWorker}
          onStop={() => postAction({ action: "stop", jobId: job?.id })}
          onPauseRender={() => postAction({ action: "pause-render", jobId: job?.id })}
          onResumeRender={() => postAction({ action: "resume-render", jobId: job?.id })}
        />
        <WorkerStatus
          job={job}
          videoWorkerStatus={videoWorkerStatus}
          productionWorkerStatus={productionWorkerStatus}
        />
      </div>

      <QueueDepths depths={job?.queueDepths} />
      <RecentActivity events={job?.recentEvents} />
    </>
  );
}

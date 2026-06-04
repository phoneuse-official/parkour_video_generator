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
import { videoWorkerApi } from "@/lib/videoWorkerApi";

type Daily100Response = {
  job?: ProductionJobClient | null;
  error?: string;
};

type ProductionWorkersResponse = ProductionWorkerStatus & {
  error?: string;
};

const DEFAULT_SETTINGS: ProductionSettings = {
  targetVideos: 100,
  batchSize: 5,
  maxBatches: 28,
  productionMode: "fast",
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

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      void refreshVideoWorker();
      void fetch("/api/production/workers", { cache: "no-store" })
        .then((response) => response.json())
        .then((data: ProductionWorkersResponse) => {
          setProductionWorkerStatus({
            count: data.count ?? 0,
            runtime: data.runtime ?? "unknown",
          });
        })
        .catch(() => {
          setProductionWorkerStatus({ count: 0, runtime: "unknown" });
        });
      const response = await fetch("/api/production/daily100", { cache: "no-store" });
      setJob(await parseDaily100Response(response));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [refreshVideoWorker]);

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

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return (
    <>
      <div className="grid gap-4 xl:grid-cols-[1fr_0.85fr]">
        <ProductionControls
          job={job}
          productionWorkerStatus={productionWorkerStatus}
          settings={settings}
          loading={loading}
          error={error}
          onSettingsChange={setSettings}
          onRefresh={refresh}
          onStart={() => postAction(settings)}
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

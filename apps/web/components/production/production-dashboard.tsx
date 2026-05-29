"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ProductionControls,
  type ProductionJobClient,
  type ProductionSettings,
} from "@/components/production/production-controls";
import { QueueDepths } from "@/components/production/queue-depths";
import { WorkerStatus } from "@/components/production/worker-status";

type Daily100Response = {
  job?: ProductionJobClient | null;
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

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/production/daily100", { cache: "no-store" });
      setJob(await parseDaily100Response(response));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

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

  return (
    <>
      <div className="grid gap-4 xl:grid-cols-[1fr_0.85fr]">
        <ProductionControls
          job={job}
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
        <WorkerStatus job={job} />
      </div>

      <QueueDepths depths={job?.queueDepths} />
    </>
  );
}

"use client";

import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, CircleDashed } from "lucide-react";

const VIDEO_WORKER_BASE =
  process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE || "http://localhost:8789";
const STUDIO_WORKER_BASE =
  process.env.NEXT_PUBLIC_PROJECTX_API_BASE ||
  process.env.NEXT_PUBLIC_STUDIO_WORKER_BASE ||
  "http://localhost:8790";

type ServiceStatus = "checking" | "online" | "offline" | "optional";

type ServiceRow = {
  name: string;
  status: ServiceStatus;
  detail: string;
};

async function checkHealth(baseUrl: string, signal: AbortSignal): Promise<ServiceStatus> {
  try {
    const response = await fetch(`${baseUrl}/api/health`, {
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      return "offline";
    }
    const payload = (await response.json().catch(() => null)) as { ok?: unknown } | null;
    return payload?.ok === true ? "online" : "offline";
  } catch {
    return signal.aborted ? "checking" : "offline";
  }
}

export function ServiceHealth() {
  const [videoWorkerStatus, setVideoWorkerStatus] = useState<ServiceStatus>("checking");
  const [studioWorkerStatus, setStudioWorkerStatus] = useState<ServiceStatus>("checking");

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void checkHealth(VIDEO_WORKER_BASE, controller.signal).then((status) => {
      if (active) setVideoWorkerStatus(status);
    });
    void checkHealth(STUDIO_WORKER_BASE, controller.signal).then((status) => {
      if (active) setStudioWorkerStatus(status);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const services = useMemo<ServiceRow[]>(
    () => [
      {
        name: "Web",
        status: "online",
        detail: "Next.js dashboard and API routes are serving this page.",
      },
      {
        name: "Video worker",
        status: videoWorkerStatus,
        detail:
          videoWorkerStatus === "online"
            ? `Reachable at ${VIDEO_WORKER_BASE}.`
            : videoWorkerStatus === "checking"
              ? `Checking ${VIDEO_WORKER_BASE}/api/health.`
              : `Offline at ${VIDEO_WORKER_BASE}. Start it with ./start.sh full or pnpm worker:dev.`,
      },
      {
        name: "Studio worker",
        status: studioWorkerStatus,
        detail:
          studioWorkerStatus === "online"
            ? `Reachable at ${STUDIO_WORKER_BASE}.`
            : studioWorkerStatus === "checking"
              ? `Checking ${STUDIO_WORKER_BASE}/api/health.`
              : `Offline at ${STUDIO_WORKER_BASE}. Start it with ./start.sh full or pnpm projectx:dev.`,
      },
      {
        name: "Windows worker",
        status: "optional",
        detail: "Only required for Windows-specific rendering or publishing integrations.",
      },
    ],
    [studioWorkerStatus, videoWorkerStatus],
  );

  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-base font-semibold">Services</h2>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {services.map((service) => {
          const online = service.status === "online";
          return (
            <div key={service.name} className="rounded-lg bg-background p-4">
              <div className="flex items-center gap-2">
                {online ? (
                  <CheckCircle2 className="h-4 w-4 text-green-400" />
                ) : (
                  <CircleDashed className="h-4 w-4 text-muted-foreground" />
                )}
                <h3 className="text-sm font-semibold">{service.name}</h3>
                <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                  {service.status}
                </span>
              </div>
              <p className="mt-2 text-xs leading-5 text-muted-foreground">{service.detail}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

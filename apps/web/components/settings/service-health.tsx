import { CheckCircle2, CircleDashed } from "lucide-react";
import { TranslatedText } from "@/components/i18n/translated-text";
import { productionWorkerBaseUrl } from "@/lib/productionWorkerProxy";
import { WORKER_PROXY_TOKEN_HEADER } from "@/lib/workerProxyAccess";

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
  detailVars?: Record<string, string | number>;
};

async function fetchHealthResponse(
  url: string,
  options: { headers?: HeadersInit; timeoutMs: number },
): Promise<Response | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    return await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
      headers: options.headers,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function checkHealth(baseUrl: string): Promise<ServiceStatus> {
  const response = await fetchHealthResponse(`${baseUrl}/api/health`, { timeoutMs: 1200 });
  if (!response?.ok) {
    return "offline";
  }
  const payload = (await response.json().catch(() => null)) as { ok?: unknown } | null;
  return payload?.ok === true ? "online" : "offline";
}

/** Render-host endpoints (nginx `/healthz`, worker `/api/worker/health`) may
 * answer with plain text, so any 2xx counts as online unless a JSON body
 * explicitly reports ok: false. */
async function checkRemoteHealth(
  url: string,
  headers?: HeadersInit,
): Promise<ServiceStatus> {
  const response = await fetchHealthResponse(url, { headers, timeoutMs: 3500 });
  if (!response?.ok) {
    return "offline";
  }
  const payload = (await response.json().catch(() => null)) as { ok?: unknown } | null;
  return payload?.ok === false ? "offline" : "online";
}

function ServiceGrid({ services }: { services: ServiceRow[] }) {
  return (
    <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
      <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]"><TranslatedText value="Services" /></h2>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {services.map((service) => {
          const online = service.status === "online";
          return (
            <div key={service.name} data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
              <div className="flex items-center gap-2">
                {online ? (
                  <CheckCircle2 className="h-4 w-4 text-[#55C998] [.light_&]:text-[#167A53]" />
                ) : (
                  <CircleDashed className="h-4 w-4 text-muted-foreground" />
                )}
                <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]"><TranslatedText value={service.name} /></h3>
                <span className="rounded-full border border-white/[0.08] bg-white/[0.035] px-2 py-0.5 text-[11px] font-medium text-[#929CAA] [.light_&]:border-black/[0.08] [.light_&]:bg-white/35 [.light_&]:text-[#687383]">
                  <TranslatedText value={service.status} />
                </span>
              </div>
              <p className="mt-2 text-xs leading-5 text-[#929CAA] [.light_&]:text-[#526071]">
                <TranslatedText value={service.detail} vars={service.detailVars} />
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export async function ServiceHealth() {
  const productionBase = productionWorkerBaseUrl();

  if (productionBase) {
    const token = process.env.WORKER_PROXY_TOKEN?.trim();
    const workerHeaders: HeadersInit | undefined = token
      ? { [WORKER_PROXY_TOKEN_HEADER]: token }
      : undefined;
    const [renderHostStatus, remixWorkerStatus] = await Promise.all([
      checkRemoteHealth(`${productionBase}/healthz`),
      checkRemoteHealth(`${productionBase}/api/worker/health`, workerHeaders),
    ]);

    const services: ServiceRow[] = [
      {
        name: "Web",
        status: "online",
        detail: "Next.js dashboard and API routes are serving this page.",
      },
      {
        name: "Render host (VPS)",
        status: renderHostStatus,
        detail:
          renderHostStatus === "online"
            ? "Reachable at {url}."
            : "Offline at {url}. Check the VPS and its reverse proxy, then refresh.",
        detailVars: { url: `${productionBase}/healthz` },
      },
      {
        name: "Remix worker",
        status: remixWorkerStatus,
        detail:
          remixWorkerStatus === "online"
            ? "Reachable at {url}."
            : "Offline at {url}. Check the worker service on the render host, then refresh.",
        detailVars: { url: `${productionBase}/api/worker/health` },
      },
    ];

    return <ServiceGrid services={services} />;
  }

  const [videoWorkerStatus, studioWorkerStatus] = await Promise.all([
    checkHealth(VIDEO_WORKER_BASE),
    checkHealth(STUDIO_WORKER_BASE),
  ]);

  const services: ServiceRow[] = [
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
          ? "Reachable at {url}."
          : videoWorkerStatus === "checking"
            ? "Checking {url}."
            : "Offline at {url}. Start the video worker, then refresh.",
      detailVars: {
        url: videoWorkerStatus === "checking" ? `${VIDEO_WORKER_BASE}/api/health` : VIDEO_WORKER_BASE,
      },
    },
    {
      name: "Studio worker",
      status: studioWorkerStatus,
      detail:
        studioWorkerStatus === "online"
          ? "Reachable at {url}."
          : studioWorkerStatus === "checking"
            ? "Checking {url}."
            : "Setup required at {url}. Start the studio worker when this engine is needed.",
      detailVars: {
        url: studioWorkerStatus === "checking" ? `${STUDIO_WORKER_BASE}/api/health` : STUDIO_WORKER_BASE,
      },
    },
    {
      name: "Windows worker",
      status: "optional",
      detail: "Only required for Windows-specific rendering or publishing integrations.",
    },
  ];

  return <ServiceGrid services={services} />;
}

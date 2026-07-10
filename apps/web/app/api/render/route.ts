import { POST as localPOST } from "./localRoute";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Proxied renders hold the connection to the VPS for the whole render —
// 60s cut real renders off mid-flight (Vercel clamps to the plan's max).
export const maxDuration = 300;

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, "/api/render");
  if (proxied) {
    return proxied;
  }
  return requireWorkerProxyAuthForLocalFallback(req) ?? localPOST(req);
}

export const POST = auditedOperatorRoute(post);

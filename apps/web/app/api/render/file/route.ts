import {
  GET as localGET,
  HEAD as localHEAD,
} from "./localRoute";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(req: Request) {
  const proxied = await proxyToProductionWorker(req, "/api/render/file");
  if (proxied) {
    return proxied;
  }
  return requireWorkerProxyAuthForLocalFallback(req) ?? localGET(req);
}

export async function HEAD(req: Request) {
  const proxied = await proxyToProductionWorker(req, "/api/render/file");
  if (proxied) {
    return proxied;
  }
  return requireWorkerProxyAuthForLocalFallback(req) ?? localHEAD(req);
}

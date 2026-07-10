import { NextResponse } from "next/server";
import { createDraftProjectFromInput } from "@/lib/projects/createProject";
import { readProjects, upsertProject } from "@/lib/projects/store";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  return NextResponse.json({ projects: await readProjects() });
}

async function post(request: Request) {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const project = createDraftProjectFromInput(
    body && typeof body === "object" ? (body as Record<string, unknown>) : {},
  );

  return NextResponse.json({ project: await upsertProject(project) }, { status: 201 });
}

export const POST = auditedOperatorRoute(post);

import { NextResponse } from "next/server";

import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { planStudioVisualSlotsDirected, searchStudioBrollCandidates } from "@/lib/studioBroll";
import type { StudioVisualSlot } from "@/lib/studioBrollTypes";
import type { StudioCandidateMode } from "@/components/studio/types";
import { isScriptMode } from "@/lib/types";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

function primarySearchMode(slot: StudioVisualSlot): StudioCandidateMode {
  if (slot.timingHint === "opening") {
    return "hook_graphic";
  }
  if (slot.preferredTypes[0] === "ai_image") return "ai_image";
  if (slot.preferredTypes[0] === "ai_video") return "ai_video";
  if (slot.preferredTypes.includes("proof") || slot.preferredTypes.includes("web_screenshot")) {
    return "proof";
  }
  return "meme";
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  limit: number,
  mapper: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      results[index] = await mapper(values[index]!, index);
    }
  }));
  return results;
}

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  let body: { script?: unknown; includeCandidates?: unknown; sourceUrl?: unknown; companyId?: unknown; scriptMode?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  if (typeof body.script !== "string" || body.script.trim() === "") {
    return NextResponse.json({ error: "`script` must be a non-empty string." }, { status: 400 });
  }

  try {
    const scriptMode = isScriptMode(body.scriptMode) ? body.scriptMode : undefined;
    const plan = await planStudioVisualSlotsDirected(body.script, { scriptMode });
    const slots = plan.slots;
    if (body.includeCandidates !== true) {
      return NextResponse.json({ slots, planSource: plan.source });
    }

    const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl : undefined;
    const company = resolveCompanyConfig(body.companyId);
    const hydrated = await mapWithConcurrency(slots, 2, async (slot) => {
        const candidates = await searchStudioBrollCandidates({
          mode: primarySearchMode(slot),
          query: slot.query,
          sourceUrl,
          companyId: company?.id,
          fastPrefill: true,
        }).catch(() => []);
        return {
          ...slot,
          candidates: candidates.map((candidate) => ({
            ...candidate,
            slotId: slot.id,
          })),
          selectedCandidateId: undefined,
        };
      });
    return NextResponse.json({ slots: hydrated, planSource: plan.source });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}

export const POST = auditedOperatorRoute(post);

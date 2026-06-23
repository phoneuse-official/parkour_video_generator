import { NextResponse } from "next/server";

import { planStudioVisualSlotsDirected, searchStudioBrollCandidates } from "@/lib/studioBroll";
import type { StudioVisualSlot } from "@/lib/studioBrollTypes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

function primarySearchMode(slot: StudioVisualSlot): "proof" | "meme" | "hook_graphic" {
  if (slot.timingHint === "opening") {
    return slot.preferredTypes[0] === "hook_graphic" ? "hook_graphic" : "proof";
  }
  if (slot.preferredTypes.includes("proof") || slot.preferredTypes.includes("web_screenshot")) {
    return "proof";
  }
  return "meme";
}

export async function POST(req: Request) {
  let body: { script?: unknown; includeCandidates?: unknown; sourceUrl?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  if (typeof body.script !== "string" || body.script.trim() === "") {
    return NextResponse.json({ error: "`script` must be a non-empty string." }, { status: 400 });
  }

  try {
    const plan = await planStudioVisualSlotsDirected(body.script);
    const slots = plan.slots;
    if (body.includeCandidates !== true) {
      return NextResponse.json({ slots, planSource: plan.source });
    }

    const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl : undefined;
    const hydrated = await Promise.all(
      slots.map(async (slot) => {
        const candidates = await searchStudioBrollCandidates({
          mode: primarySearchMode(slot),
          query: slot.query,
          sourceUrl,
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
      }),
    );
    return NextResponse.json({ slots: hydrated, planSource: plan.source });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}

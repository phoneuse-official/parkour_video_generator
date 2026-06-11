import "server-only";

import { createHash } from "node:crypto";

import type { VoiceVariationId } from "@/lib/types";

export function generatedSegmentAudioFileName(params: {
  scopedVariantId: string;
  segmentIndex: number;
  speaker: string;
  spokenText: string;
  voiceVariation?: VoiceVariationId;
}): string {
  const digest = createHash("sha1")
    .update(params.scopedVariantId)
    .update("\0")
    .update(String(params.segmentIndex))
    .update("\0")
    .update(params.speaker)
    .update("\0")
    .update(params.voiceVariation ?? "natural")
    .update("\0")
    .update(params.spokenText)
    .digest("hex")
    .slice(0, 10);

  return `seg-${params.scopedVariantId}-${String(params.segmentIndex).padStart(3, "0")}-${digest}.mp3`;
}

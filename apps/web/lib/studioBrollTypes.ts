import type { BrollMediaType, BrollSource, ScriptMode } from "@/lib/types";

export type StudioBrollCandidateType =
  | "proof"
  | "meme"
  | "hook_graphic"
  | "ai_image"
  | "ai_video"
  | "web_screenshot"
  | "uploaded";

export type StudioBrollCandidate = {
  id: string;
  slotId?: string;
  type: StudioBrollCandidateType;
  title: string;
  url: string;
  thumbnailUrl?: string;
  sourceUrl?: string;
  evidenceText?: string;
  relevanceScore: number;
  freshnessScore?: number;
  memeScore?: number;
  aiGenerated: boolean;
  provider: BrollSource | "proof" | "openai" | "gemini" | "placeholder";
  mediaType: BrollMediaType;
  attributionSource?: string;
  status?: "ready" | "provider_required" | "failed";
  note?: string;
};

export type StudioVisualSlot = {
  id: string;
  lineNumber: number;
  scriptMode?: ScriptMode;
  speaker: string;
  scriptText: string;
  intent: string;
  timingHint: "opening" | "proof" | "meme" | "explain" | "reaction" | "cta";
  preferredTypes: StudioBrollCandidateType[];
  query: string;
  selectedCandidateId?: string;
  confirmed: boolean;
  candidates: StudioBrollCandidate[];
};

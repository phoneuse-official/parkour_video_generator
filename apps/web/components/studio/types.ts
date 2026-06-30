import type { StudioBrollCandidateType } from "@/lib/studioBrollTypes";
import type { ScriptMode } from "@/lib/types";

export type SourceUrlStatus =
  | { kind: "idle" }
  | { kind: "loading"; message: string }
  | { kind: "ready"; message: string }
  | { kind: "error"; message: string };

export type HandoffStatus =
  | { kind: "idle" }
  | { kind: "loading"; message: string }
  | { kind: "ready"; message: string }
  | { kind: "error"; message: string };

export type BrollWorkbenchStatus =
  | { kind: "idle" }
  | { kind: "loading"; message: string }
  | { kind: "ready"; message: string }
  | { kind: "error"; message: string };

export type StudioStep = "source" | "script" | "final";

export const STUDIO_SCRIPT_MODE_OPTIONS: Array<{
  value: ScriptMode;
  label: string;
  detail: string;
}> = [
  {
    value: "soft_ad_short",
    label: "Soft ad short",
    detail: "Hook, proof, tension, late product bridge, CTA.",
  },
  {
    value: "tool_or_resource",
    label: "Tool/resource",
    detail: "Resource-first value with proof-heavy B-roll.",
  },
  {
    value: "technical_explainer",
    label: "Technical explainer",
    detail: "Concept and mechanism visuals with fewer memes.",
  },
  {
    value: "fix_tutorial",
    label: "Fix tutorial",
    detail: "Step-by-step workflow with screen or process visuals.",
  },
];

export type StudioCandidateMode = Extract<
  StudioBrollCandidateType,
  "proof" | "meme" | "hook_graphic" | "ai_image" | "ai_video"
>;

export function studioStatusClass(kind: "idle" | "loading" | "ready" | "error") {
  if (kind === "error") return "border-red-500/30 bg-red-500/10 text-red-300";
  if (kind === "loading") return "border-yellow-500/30 bg-yellow-500/10 text-yellow-200";
  return "border-blue-500/30 bg-blue-500/10 text-blue-300";
}

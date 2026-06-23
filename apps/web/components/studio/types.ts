import type { StudioBrollCandidateType } from "@/lib/studioBrollTypes";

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

export type StudioCandidateMode = Extract<
  StudioBrollCandidateType,
  "proof" | "meme" | "hook_graphic" | "ai_image" | "ai_video"
>;

export function studioStatusClass(kind: "idle" | "loading" | "ready" | "error") {
  if (kind === "error") return "border-red-500/30 bg-red-500/10 text-red-300";
  if (kind === "loading") return "border-yellow-500/30 bg-yellow-500/10 text-yellow-200";
  return "border-blue-500/30 bg-blue-500/10 text-blue-300";
}

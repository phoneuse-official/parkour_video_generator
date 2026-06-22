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
  "proof" | "meme" | "ai_image" | "ai_video"
>;

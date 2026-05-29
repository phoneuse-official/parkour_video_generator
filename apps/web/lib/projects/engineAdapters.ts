import type { ProjectEngine, ProjectSourceKind } from "./types";

export function preferredEngineForSource(
  sourceKind: ProjectSourceKind,
): ProjectEngine {
  if (sourceKind === "instagram_or_upload") {
    return "video_worker";
  }
  if (sourceKind === "reference_product") {
    return "projectx";
  }
  if (sourceKind === "discovery_candidate" || sourceKind === "social_url") {
    return "remotion";
  }
  return "remotion";
}

export function userFacingActionForEngine(engine: ProjectEngine): string {
  if (engine === "video_worker") {
    return "Remix source video";
  }
  if (engine === "projectx") {
    return "Build studio video";
  }
  if (engine === "daily100") {
    return "Run production batch";
  }
  return "Make variants";
}

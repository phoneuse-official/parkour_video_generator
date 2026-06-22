import type { SourceVideo } from "@/types";

export const REMIX_HANDOFF_STORAGE_KEY = "parkourforge:studio-remix-handoff";

export type RemixHandoff = {
  version: 1;
  sourceVideos: SourceVideo[];
  selectedVideoIds: string[];
  title?: string;
  createdAt: number;
};

export function parseRemixHandoff(value: string | null): RemixHandoff | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as Partial<RemixHandoff>;
    if (
      parsed.version !== 1 ||
      !Array.isArray(parsed.sourceVideos) ||
      !Array.isArray(parsed.selectedVideoIds) ||
      typeof parsed.createdAt !== "number"
    ) {
      return null;
    }

    return {
      version: 1,
      sourceVideos: parsed.sourceVideos.filter(
        (video): video is SourceVideo =>
          typeof video === "object" &&
          video !== null &&
          typeof video.id === "string" &&
          typeof video.sourceType === "string" &&
          typeof video.sourceLabel === "string" &&
          typeof video.sourceRef === "string",
      ),
      selectedVideoIds: parsed.selectedVideoIds.filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      ),
      title: typeof parsed.title === "string" ? parsed.title : undefined,
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

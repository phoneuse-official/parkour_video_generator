export type RenderEngine = "worker-ffmpeg" | "remotion";

export type JobStatus = "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED";
export type ProjectMode = "growth" | "ad";
export type ScriptInputMode = "topic" | "script" | "reference" | "remix";
export type SubtitlePosition = "bottom" | "center" | "safe" | "none";

export type VideoJob = {
  id: string;
  title: string;
  status: JobStatus;
  phase: string;
  progress: number;
  renderEngine: RenderEngine;
  sourceType?: string;
  sourceLabel?: string;
  sourceRef?: string;
  originalPath?: string;
  workDir?: string;
  finalPath?: string;
  previewUrl?: string;
  outputLabel?: string;
  errorMessage?: string;
  selectedCharacterIds: string[];
  subtitleTemplateId: string;
  subtitlePosition: SubtitlePosition;
  resolution: "1080x1920";
  projectMode: ProjectMode;
  scriptInputMode?: ScriptInputMode;
  hardAdId?: string | null;
  parentJobId?: string;
  variantIndex?: number;
  createdAt: string;
  updatedAt: string;
};

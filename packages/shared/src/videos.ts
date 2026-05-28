export type SourceVideo = {
  id: string;
  sourceType: "upload" | "video" | "profile";
  sourceLabel: string;
  sourceRef: string;
  shortcode?: string;
  caption?: string;
  posterUrl?: string;
  previewUrl?: string;
  durationLabel?: string;
  durationSec?: number;
  timestamp?: string;
  publishedAt?: string;
};

export type VideoWorkerBootstrap = {
  user: unknown;
  jobs: unknown[];
  sourceVideos?: SourceVideo[];
  transactions: unknown[];
  characters: unknown[];
  subtitleTemplates: unknown[];
  subtitlePositions: unknown[];
  projectModes: unknown[];
  videoStyles: unknown[];
  scriptInputOptions: unknown[];
  creditPacks: unknown[];
};

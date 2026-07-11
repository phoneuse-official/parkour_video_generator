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
  sourceKey?: string;
  authorHandle?: string;
  forbiddenCreatorTerms?: string[];
  autoDiscovered?: boolean;
  primaryMetric?: number;
  plays?: number;
  views?: number;
  likes?: number;
  comments?: number;
};

export type HardAd = {
  id: string;
  label: string;
  brand?: string;
  variant?: string;
  filename?: string;
  originalName?: string;
  videoUrl?: string;
  enabled: boolean;
  configuredEnabled?: boolean;
  health?: "available" | "missing" | "unavailable";
  healthReason?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  size?: number;
  createdAt?: string;
  updatedAt?: string;
};

export type VideoWorkerBootstrap = {
  user: unknown;
  jobs: unknown[];
  sourceVideos?: SourceVideo[];
  characters: unknown[];
  subtitleTemplates: unknown[];
  subtitlePositions: unknown[];
  projectModes: unknown[];
  videoStyles: unknown[];
  scriptInputOptions: unknown[];
  hardAds?: HardAd[];
};

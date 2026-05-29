export type ProjectSourceKind =
  | "topic"
  | "manual_script"
  | "social_url"
  | "discovery_candidate"
  | "instagram_or_upload"
  | "reference_product";

export type ProjectEngine =
  | "remotion"
  | "projectx"
  | "video_worker"
  | "daily100";

export type ProjectStatus =
  | "draft"
  | "scripted"
  | "variants_ready"
  | "rendering"
  | "review"
  | "ready_to_post"
  | "posted"
  | "failed";

export type Project = {
  id: string;
  title: string;
  companyId: string;
  sourceKind: ProjectSourceKind;
  engine: ProjectEngine;
  status: ProjectStatus;
  source: {
    url?: string;
    text?: string;
    platform?: string;
    candidateId?: string;
    uploadedFileName?: string;
  };
  scriptPlan?: {
    hook?: string;
    script?: string;
    bridgePlanId?: string;
    qualityScore?: number;
    issues?: string[];
  };
  variants: Array<{
    id: string;
    title: string;
    script: string;
    renderId?: string;
    qualityScore?: number;
    selected?: boolean;
  }>;
  renders: Array<{
    id: string;
    variantId?: string;
    url: string;
    localPath?: string;
    engine: ProjectEngine;
    fps?: number | null;
    warnings?: string[];
    createdAt: string;
  }>;
  exportState?: {
    driveStatus?: "disabled" | "uploaded" | "failed";
    driveUrl?: string;
    publishingStatus?: "not_requested" | "queued" | "failed" | "posted";
  };
  performance?: {
    views?: number;
    likes?: number;
    comments?: number;
    saves?: number;
    notes?: string;
  };
  createdAt: string;
  updatedAt: string;
};

// ─── User & Auth ───
export interface User {
  id: string;
  name: string;
  email: string;
  tier: "FREE" | "CREATOR" | "PRO" | "TEAM";
  avatarUrl?: string;
  provider: string;
  billingStatus: "ACTIVE" | "INACTIVE" | "TRIAL";
  planName: string;
  renewalLabel?: string;
}

// ─── Characters ───
export interface Character {
  id: string;
  label: string;
  slot: "left" | "right";
  assetPath: string;
  previewUrl: string;
  voiceId: string;
  description: string;
  brandName?: string;
  kitId?: string;
  uploaded?: boolean;
}

// ─── Subtitle Templates ───
export interface SubtitleTemplate {
  id: string;
  label: string;
  previewUrl?: string;
  category: "static" | "karaoke" | "karaoke-solo";
}

// ─── Source Videos ───
export interface SourceVideo {
  id: string;
  shortcode?: string;
  caption?: string;
  posterUrl?: string;
  previewUrl?: string;
  sourceType: "upload" | "video" | "profile";
  sourceLabel: string;
  sourceRef: string;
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
}

// ─── Jobs ───
export type JobStatus = "QUEUED" | "PROCESSING" | "PAUSED" | "COMPLETED" | "FAILED";
export type ProjectMode = "growth" | "ad";
export type ScriptInputMode = "topic" | "script" | "reference" | "remix";
export type SubtitlePosition = "bottom" | "center" | "safe" | "none";

export interface Job {
  id: string;
  title: string;
  status: JobStatus;
  phase: string;
  progress: number;
  sourceVideoId?: string;
  sourceType?: string;
  sourceLabel?: string;
  sourceRef?: string;
  posterSeed?: string;
  originalPath?: string;
  workDir?: string;
  finalPath?: string;
  previewUrl?: string;
  outputLabel?: string;
  errorMessage?: string;
  selectedCharacterIds: string[];
  subtitleTemplateId: string;
  subtitlePosition: SubtitlePosition;
  resolution: string;
  projectMode: ProjectMode;
  videoStyleId?: string;
  scriptInputMode?: ScriptInputMode;
  productName?: string;
  productSummary?: string;
  productUrl?: string;
  targetAudience?: string;
  ctaText?: string;
  editorStateJson?: string;
  fixStateJson?: string;
  fixState?: Record<string, unknown>;
  hardAdId?: string | null;
  parentJobId?: string;
  variantIndex?: number;
  batchVariantTarget?: number;
  batchVariantCanary?: number;
  fanoutState?: string;
  fanoutBlockedReason?: string;
  durationLabel?: string;
  /** Worker queue discriminator. Absent (legacy feeds) or "remix" means the
   * remix pipeline; "exclusive" marks per-video dapital/cluely queue jobs. */
  pipeline?: string;
  /** Exclusive pipeline only: the client company the job renders for. */
  companyId?: string;
  /** Exclusive pipeline only: UTC day key (YYYY-MM-DD) stamped by the worker
   * feed when available; grouping falls back to the createdAt UTC day. */
  batchDayKey?: string;
  /** Exclusive success-goal identity and target. Replacement attempts share
   * the request key but do not increase goalTarget. */
  requestKey?: string;
  goalTarget?: number;
  goalStatus?: "active" | "completed" | "circuit_open";
  goalCircuitReason?: string;
  replacementForJobId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HardAd {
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
}

// ─── Script Plan ───
export interface ScenePlan {
  speaker: string;
  purpose: string;
  line: string;
  visual: string;
  sceneIntent?: string | Record<string, unknown>;
  delivery?: Record<string, unknown>;
  viralLane?: string;
  scenePurpose?: string;
  evidenceStrength?: string;
  directorQueries?: Record<string, string>;
  scriptCritic?: Record<string, unknown>;
  audioMode?: "original" | "cloned_tts" | "plain_tts";
  ttsSpeed?: number;
  targetDuration?: number;
  sourceSegments?: {
    start: number;
    end: number;
    path: string;
  };
}

export interface ScriptPlan {
  topic: string;
  hook: string;
  scenes: ScenePlan[];
  bridge?: {
    copy: string;
    visual: string;
  };
  notes?: string[];
  scriptCritic?: Record<string, unknown>;
  styleId?: string;
  durationId?: string;
  projectMode: ProjectMode;
}

// ─── Ad Brief ───
export interface AdBrief {
  productName: string;
  productSummary: string;
  productUrl: string;
  targetAudience: string;
  ctaText: string;
}

// ─── Assets ───
export interface Asset {
  id: string;
  label: string;
  filename: string;
  url: string;
  previewImageUrl?: string;
  type: string;
  mediaType: string;
  sourceUrl?: string;
  directorPlacement?: string;
  size?: number;
}

// ─── Scene Media ───
export interface SceneMedia {
  [sceneIndex: number]: {
    assetId: string;
    placement: "top-card" | "feature-full" | "center-card";
    motionTreatment?: "gentle-push" | "graphic-motion" | "screen-flow" | "static";
  };
}

// ─── Editor State (Soft Ad) ───
export interface EditorState {
  plan: ScriptPlan;
  bridge?: {
    copy: string;
    visual: string;
  };
  sceneMedia: SceneMedia;
  assets: Asset[];
  ttsSettings: {
    [sceneIndex: number]: {
      speed: number;
      audioMode: string;
    };
  };
  subtitleTemplateId: string;
  subtitlePosition: string;
  backgroundIndex: number;
  characterId: string;
  soundEffectsEnabled: boolean;
}

// ─── Render Job ───
export interface RenderJob {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  progress: number;
  phase?: string;
  outputPath?: string;
  error?: string;
  createdAt: string;
}

// ─── Auto Source Job ───
export interface AutoSourceJob {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  progress: number;
  sceneDecisions?: Record<number, {
    status: "approved" | "rejected" | "skipped";
    assetId?: string;
    reason?: string;
  }>;
}

// ─── Project Folder ───
export interface ProjectFolder {
  id: string;
  name: string;
  description?: string;
  color: string;
  icon: string;
  jobIds: string[];
  createdAt: string;
  updatedAt: string;
}

// ─── Task (Completed Render) ───
export interface CompletedTask {
  id: string;
  title: string;
  outputPath: string;
  previewUrl?: string;
  duration?: number;
  createdAt: string;
  projectMode: ProjectMode;
  scriptInputMode?: ScriptInputMode;
  subtitleTemplateId?: string;
  subtitlePosition?: SubtitlePosition;
  folderId?: string;
}

// ─── Bootstrap Response ───
export interface BootstrapData {
  user: User;
  jobs: Job[];
  characters: Character[];
  subtitleTemplates: SubtitleTemplate[];
  subtitlePositions: string[];
  projectModes: { id: ProjectMode; label: string }[];
  videoStyles: { id: string; label: string }[];
  scriptInputOptions: { id: ScriptInputMode; label: string }[];
  folders: ProjectFolder[];
  completedTasks: CompletedTask[];
  hardAds?: HardAd[];
}

// ─── API Config ───
export interface ApiConfig {
  baseUrl: string;
  projectXBaseUrl: string;
}

import type { CompanyId } from "@/config/brand";
import type { NeuralViralityReport } from "@/lib/neuralViralityTypes";

export type DiscoveryPlatform = "reddit" | "x" | "linkedin" | "web" | "instagram";
export type DiscoveryProviderName = DiscoveryPlatform;

export type CandidatePost = {
  id: string;
  platform: DiscoveryPlatform;
  nativeId: string;
  url: string;
  authorHandle: string | null;
  authorDisplayName: string | null;
  postedAt: string | null;
  fetchedAt: string;
  title: string | null;
  text: string;
  metrics: {
    likes: number | null;
    comments: number | null;
    shares: number | null;
    reposts: number | null;
    upvotes: number | null;
    upvoteRatio: number | null;
    views: number | null;
  };
  media?: Array<{
    url: string;
    type: "image" | "video" | "gif" | "unknown";
    previewUrl?: string;
    source?: string;
  }>;
  sourceContext: {
    subreddit?: string;
    query?: string;
    handle?: string;
    verificationLevel?: "verified" | "weakVerified";
    verificationReason?: string;
  };
  flags: {
    over18?: boolean;
    stickied?: boolean;
    reply?: boolean;
    repost?: boolean;
  };
  raw: unknown;
};

export type BridgePlan = {
  id: string;
  companyId: CompanyId;
  candidateId: string;
  sourcePain: string;
  productConnection: string;
  recommendedHook: string;
  payoffLine: string;
  forcedRiskScore: number;
  judgeReasoning: string;
};

export type BridgeDecision =
  | {
      kind: "accepted";
      plan: BridgePlan;
      bridgeWarning?: string;
    }
  | {
      kind: "rejected";
      reason: "forced-bridge";
      plan: BridgePlan;
    };

export type CandidateScores = {
  engagementVelocity: number;
  hookQuality: number;
  topicFit: Record<CompanyId, number>;
  bridgeable: Record<CompanyId, number>;
  compositeScore: Record<CompanyId, number>;
  reasons: Record<CompanyId, string>;
  materialGrade?: "A" | "B" | "C" | "D";
  placementTier?: "A" | "B" | "C" | "D";
  brandSafety?: "safe" | "review" | "blocked";
  brandSafetyReason?: string;
};

export type QueueStatus =
  | "new"
  | "bridge-rejected"
  | "generated"
  | "rendered"
  | "published"
  | "rejected"
  | "expired";

export type DriveUploadStatus = "disabled" | "uploaded" | "failed";

export type RenderedDriveMetadata = {
  driveUploadStatus?: DriveUploadStatus;
  driveFileId?: string;
  driveWebViewLink?: string;
  driveFolderId?: string;
  driveUploadedAt?: string;
  driveUploadError?: string;
};

export type RenderedPublishMetadata = {
  publishScore?: number;
  readyToPost?: boolean;
  publishNotes?: string[];
  growthQa?: {
    status: "pass" | "repair" | "manual_review" | "not_applicable";
    readyToPost: boolean;
    publishScore: number;
    issues: Array<{
      type: string;
      severity: "low" | "medium" | "high";
      message: string;
      startSec?: number;
      endSec?: number;
      lineNumber?: number;
      suggestedAction: string;
    }>;
    repairActions: string[];
  };
};

export type RenderedQualityMetadata = {
  renderFps?: number | null;
  renderWarnings?: Array<{
    code: string;
    message: string;
  }>;
  posterUrl?: string;
  renderFrameQa?: {
    qaScore: number;
    bestCoverFrameId?: string;
    bestCoverTimestampSec?: number;
    issues: string[];
    notes: string;
    sampledFrames?: Array<{
      frameId: string;
      timestampSec: number;
      url?: string;
    }>;
  };
  neuralVirality?: NeuralViralityReport;
};

export type RenderedScriptMetadata = {
  keyword?: string;
  scriptScore?: number;
  scriptIssues?: string[];
  firstThreeSecondsScore?: number;
  socialResponseScore?: number;
  viralPotentialScore?: number;
  viralCandidate?: boolean;
  visualBeats?: {
    planned: number;
    resolved: number;
    fallbackCards: number;
    meaningfulVisualBeats?: number;
    genericCardCount?: number;
    entityVisualCount?: number;
    dataVisualCount?: number;
    reactionVisualCount?: number;
    brollQualityScore?: number;
    brollDistribution?: {
      totalDurationSec: number;
      beatStartsSec: number[];
      firstBeatSec?: number;
      lastBeatSec?: number;
      maxGapSeconds: number;
      frontLoaded: boolean;
    };
    maxVisualGapSeconds?: number;
    brollStyleWarnings?: string[];
    openingVisualScore?: number;
    openingVisualWarnings?: string[];
    visualDiversityScore?: number;
    visualDiversityWarnings?: string[];
  };
  captionCoverage?: {
    coveragePercent: number;
    gapFrames: number;
    emptyCaptionSegments: number;
  };
  sopCompliance?: unknown;
  publishingQueuedStatus?: "not_applicable" | "requested" | "failed";
  profileSlot?: number;
  backgroundId?: string | null;
  creativeFingerprint?: string;
  creativeDiversityScore?: number;
  duplicateRisk?: {
    level: "low" | "medium" | "high";
    reasons: string[];
  };
  captionPreset?: string;
  characterPreset?: string;
  voiceVariation?: string;
  brollStyle?: string;
};

export type SopGateAction = "pass" | "observe" | "warn" | "would_block" | "block";

export type SopGateDecision = {
  mode: string;
  blockingEnabled: boolean;
  action: SopGateAction;
  status: "pass" | "needs_review" | "fail";
  label: string;
  reason: string;
  productPlacementPct: number | null;
  ctaKeyword: string | null;
  issueCount: number;
  topIssues: string[];
  hardBlockCandidates: string[];
};

export type QueueEntry = {
  candidate: CandidatePost;
  scores: CandidateScores;
  bridgePlans?: Partial<Record<CompanyId, BridgePlan>>;
  statusByCompany: Record<CompanyId, QueueStatus>;
  generatedVariantIds?: Partial<Record<CompanyId, string[]>>;
  renderedFiles?: Partial<Record<CompanyId, Record<string, string>>>;
  renderedMetadata?: Partial<
    Record<
      CompanyId,
      Record<
        string,
        {
          title?: string;
          caption?: string;
          dmTemplate?: string;
          renderedAt: string;
        } & RenderedDriveMetadata &
          RenderedPublishMetadata &
          RenderedQualityMetadata &
          RenderedScriptMetadata
      >
    >
  >;
  rejectedReason?: string;
  scoredAt: string;
  updatedAt: string;
};

export type QueueEntryDto = Omit<QueueEntry, "candidate" | "renderedFiles"> & {
  candidate: Omit<CandidatePost, "raw">;
  renderedVariantIds?: Partial<Record<CompanyId, string[]>>;
  renderUrls?: Partial<Record<CompanyId, Record<string, string>>>;
  renderedVideos?: Partial<
    Record<
      CompanyId,
      Array<{
	        variantId: string;
	        renderUrl: string;
	        postTextUrl?: string;
	        title?: string;
        caption?: string;
        dmTemplate?: string;
        renderedAt?: string;
        driveUploadStatus?: DriveUploadStatus;
        driveFileId?: string;
        driveWebViewLink?: string;
        driveFolderId?: string;
        driveUploadedAt?: string;
        driveUploadError?: string;
        publishScore?: number;
        readyToPost?: boolean;
        publishNotes?: string[];
        growthQa?: RenderedPublishMetadata["growthQa"];
        renderFps?: number | null;
        renderWarnings?: Array<{
          code: string;
          message: string;
        }>;
        posterUrl?: string;
        renderFrameQa?: {
          qaScore: number;
          bestCoverFrameId?: string;
          bestCoverTimestampSec?: number;
          issues: string[];
          notes: string;
          sampledFrames?: Array<{
            frameId: string;
            timestampSec: number;
            url?: string;
          }>;
        };
        neuralVirality?: NeuralViralityReport;
        keyword?: string;
        scriptScore?: number;
        scriptIssues?: string[];
        firstThreeSecondsScore?: number;
        socialResponseScore?: number;
        viralPotentialScore?: number;
        viralCandidate?: boolean;
        visualBeats?: {
          planned: number;
          resolved: number;
          fallbackCards: number;
          meaningfulVisualBeats?: number;
          genericCardCount?: number;
          entityVisualCount?: number;
          dataVisualCount?: number;
          reactionVisualCount?: number;
          brollQualityScore?: number;
          brollDistribution?: {
            totalDurationSec: number;
            beatStartsSec: number[];
            firstBeatSec?: number;
            lastBeatSec?: number;
            maxGapSeconds: number;
            frontLoaded: boolean;
          };
          maxVisualGapSeconds?: number;
          brollStyleWarnings?: string[];
          openingVisualScore?: number;
          openingVisualWarnings?: string[];
          visualDiversityScore?: number;
          visualDiversityWarnings?: string[];
        };
        captionCoverage?: {
          coveragePercent: number;
          gapFrames: number;
          emptyCaptionSegments: number;
        };
        sopCompliance?: unknown;
        sopGate?: SopGateDecision | null;
        publishingQueuedStatus?: "not_applicable" | "requested" | "failed";
        profileSlot?: number;
        backgroundId?: string | null;
        creativeFingerprint?: string;
        creativeDiversityScore?: number;
        duplicateRisk?: {
          level: "low" | "medium" | "high";
          reasons: string[];
        };
        captionPreset?: string;
        characterPreset?: string;
        voiceVariation?: string;
        brollStyle?: string;
      }>
    >
  >;
};

export type DiscoveryQueueResponse = {
  entries: QueueEntryDto[];
  total: number;
  sortKey: string;
  outputDir?: string;
};

export type ProviderSeenState = {
  cooldownUntil?: string;
  seenIds?: string[];
  cursors?: Record<string, string>;
  samples?: unknown[];
};

export type ProviderScanResult = {
  provider: DiscoveryProviderName;
  candidates: CandidatePost[];
  errors: string[];
  rateLimited: boolean;
  disabled: boolean;
  seenStatePatch?: Partial<ProviderSeenState>;
};

export type DiscoveryProviderContext = {
  signal: AbortSignal;
  deadlineAt: number;
  seenState: ProviderSeenState;
};

export type DiscoveryProvider = {
  name: DiscoveryProviderName;
  scan(config: DiscoveryConfig, context: DiscoveryProviderContext): Promise<ProviderScanResult>;
};

export type XProviderMode = "apify" | "official" | "disabled";
export type RedditProviderMode = "official-json" | "oauth" | "disabled";
export type LinkedinProviderMode = "apify" | "disabled";
export type WebProviderMode = "brave" | "disabled";
export type InstagramProviderMode = "apify" | "disabled";

export type DiscoveryConfig = {
  freshnessHours: number;
  scanCadenceMinutes: number;
  manualRefreshEnabled: boolean;
  providerTimeoutMs: number;
  maxCandidatesPerScan: number;
  maxLlmScoresPerScan: number;
  maxLlmScoresPerDay: number;
  minCompositeScore: number;
  weights: {
    engagementVelocity: number;
    hookQuality: number;
    bridgeable: number;
    topicFit: number;
  };
  reddit: {
    mode: RedditProviderMode;
    sorts: Array<"hot" | "rising" | "new">;
    limitPerSubredditSort: number;
    subreddits: Record<CompanyId, string[]>;
  };
  x: {
    mode: XProviderMode;
    handles: Record<CompanyId, string[]>;
    searchQueries: Record<CompanyId, string[]>;
    minEngagement: number;
  };
  linkedin: {
    mode: LinkedinProviderMode;
    handles: Record<CompanyId, string[]>;
  };
  web: {
    mode: WebProviderMode;
    searchQueries: Record<CompanyId, string[]>;
    maxResultsPerQuery: number;
  };
  instagram: {
    mode: InstagramProviderMode;
    searchQueries: Record<CompanyId, string[]>;
    minViews: number;
    maxPagesPerQuery: number;
  };
};

export type DiscoveryUsageLogLine = {
  timestamp: string;
  kind: "score" | "bridge" | "naturalness";
  count: number;
  scanId?: string;
  candidateId?: string;
  companyId?: CompanyId;
};

export type DiscoveryScanSummary = {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  locked: boolean;
  newCount: number;
  totalQueued: number;
  llmScoresUsed: number;
  budgetLimited?: boolean;
  perPlatform: Record<
    DiscoveryPlatform,
    {
      fetched: number;
      keptAfterFilters: number;
      scored: number;
      disabled: boolean;
      rateLimited: boolean;
      errors: string[];
      filterReasons?: Record<string, number>;
    }
  >;
  perCompany: Record<
    CompanyId,
    {
      newCount: number;
      bridgeRejectedCount: number;
    }
  >;
};

export type VideoPerformance = {
  sourcePostId: string;
  bridgePlanId: string;
  variantId: string;
  companyId: CompanyId;
  publishedTo: "tiktok" | "instagram" | "youtube";
  publishedUrl: string;
  publishedAt: string;
  measuredAt: string;
  metrics: {
    views: number;
    avgWatchTimeSec?: number;
    completionRate?: number;
    likes: number;
    comments: number;
    shares: number;
    saves?: number;
  };
};

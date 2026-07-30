// Shared types used by the API route, libraries, and Remotion components.

import type { CompanyId } from "@/config/brand";
import type { BridgePlan } from "@/lib/discovery/types";
import type { ExclusiveVisualContractAuthority } from "@/lib/exclusiveVisualContract";
export type { NeuralViralityReport } from "@/lib/neuralViralityTypes";

export type SpeakerSource = "manual" | "inferred";
export type HighlightSource = "manual" | "inferred" | "none";
export type BrollSource = "manual" | "google" | "brave" | "generated" | "klipy" | "giphy";
export type BrollMediaType = "image" | "gif" | "video";
export type ScriptMode =
  | "soft_ad_short"
  | "fix_tutorial"
  | "technical_explainer"
  | "tool_or_resource";

export function isScriptMode(value: unknown): value is ScriptMode {
  return (
    value === "soft_ad_short" ||
    value === "fix_tutorial" ||
    value === "technical_explainer" ||
    value === "tool_or_resource"
  );
}

export type SelectedBackgroundClip = {
  id: string;
  path: string;
  startSec: number;
  durationSec: number;
};

export type SelectedBackgroundVideo = {
  id: string;
  path: string;
  startSec: number;
  durationSec?: number;
  clips?: SelectedBackgroundClip[];
};

export type CaptionPresetId =
  | "bottom-center"
  | "top-center"
  | "lower-left"
  | "lower-right"
  | "speaker-split"
  | "broll-aware";

export type CharacterPresetId =
  | "peter-left-stewie-right"
  | "peter-right-stewie-left"
  | "active-side-large"
  | "reaction-corner";

export type StewieAssetVariantId =
  | "stewie_clean"
  | "stewie_nano"
  | "stewie_tux_shocked"
  | "stewie_tux_excited"
  | "stewie_sweater_shocked"
  | "stewie_tux_smirk";

export type CaptionPaletteId =
  | "classic-yellow"
  | "mint-white"
  | "sky-gold"
  | "pink-lemon"
  | "red-white";

export type CaptionAnimationId =
  | "pop"
  | "rise"
  | "slide"
  | "drift";

export type VoiceVariationId =
  | "natural"
  | "slightly-bright"
  | "bright"
  | "slightly-deep"
  | "deep";

export type BrollStyleId =
  | "editorial-real"
  | "familyguy-cartoon"
  | "meme-reaction"
  | "data-heavy"
  | "mixed-fast";

export type MotionPresetId =
  | "subtle-zoom"
  | "pop-shake"
  | "slide-snap"
  | "float-bob";

export type DuplicateRisk = {
  level: "low" | "medium" | "high";
  reasons: string[];
};

export type CreativeVisualStyle = {
  profileSlot: number;
  captionPreset: CaptionPresetId;
  captionAnimation: CaptionAnimationId;
  voiceVariation: VoiceVariationId;
  characterPreset: CharacterPresetId;
  stewieAssetVariant: StewieAssetVariantId;
  stewieAssetFile?: string;
  captionPalette: CaptionPaletteId;
  brollStyle: BrollStyleId;
  motionPreset: MotionPresetId;
  backgroundId?: string | null;
  backgroundStartBucket?: number | null;
  backgroundTags?: string[];
  backgroundClipIds?: string[];
  creativeFingerprint?: string;
  duplicateRisk?: DuplicateRisk;
  creativeDiversityScore?: number;
};

export function isSelectedBackgroundVideo(
  value: unknown,
): value is SelectedBackgroundVideo {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Partial<SelectedBackgroundVideo>;
  const hasValidBase =
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.path === "string" &&
    candidate.path.length > 0 &&
    typeof candidate.startSec === "number" &&
    Number.isFinite(candidate.startSec) &&
    candidate.startSec >= 0;

  if (!hasValidBase) {
    return false;
  }

  if (candidate.clips === undefined) {
    return true;
  }

  return (
    Array.isArray(candidate.clips) &&
    candidate.clips.length > 0 &&
    candidate.clips.every((clip) =>
      Boolean(clip) &&
      typeof clip.id === "string" &&
      clip.id.length > 0 &&
      typeof clip.path === "string" &&
      clip.path.length > 0 &&
      typeof clip.startSec === "number" &&
      Number.isFinite(clip.startSec) &&
      clip.startSec >= 0 &&
      typeof clip.durationSec === "number" &&
      Number.isFinite(clip.durationSec) &&
      clip.durationSec > 0,
    )
  );
}

/**
 * A single word with its start and end time in seconds, relative to the
 * segment audio file.
 */
export type Word = {
  text: string;
  start: number;
  end: number;
  highlighted?: boolean;
  highlightColor?: string;
};

/**
 * A single line from the user's input before any model planning happens.
 * Manual overrides can be mixed into otherwise loose text.
 */
export type InputSegment = {
  id: string;
  lineNumber: number;
  rawLine: string;
  text: string;
  scriptMode?: ScriptMode;
  manualSpeaker: string | null;
  manualBroll: string | null;
  manualHighlightPhrases: string[];
};

export type PlannedBroll = {
  decisionSource: "manual" | "inferred" | "director";
  sopSlotType?:
    | "hook_graphic"
    | "proof_source"
    | "concept_visual"
    | "reaction_meme"
    | "product_bridge"
    | "cta_card"
    | "none";
  visualType:
    | "company_visual"
    | "person_visual"
    | "data_visual"
    | "source_receipt"
    | "reaction_meme"
    | "playbook_visual"
    | "proof"
    | "screenshot"
    | "reaction"
    | "chart"
    | "data_card"
    | "proof_card"
    | "playbook_card"
    | "generated"
    | "none";
  searchQuery: string;
  reactionQuery: string;
  generationPrompt: string;
  anchorPhrase: string | null;
  reuseReason?:
    | "same_mechanism_new_step"
    | "before_after_comparison"
    | "source_reinforcement"
    | "none";
  confidence: number;
  visualReason: string;
  targetStartSec?: number;
  targetDurationSec?: number;
};

export type PlannedSegment = {
  id: string;
  lineNumber: number;
  rawLine: string;
  text: string;
  scriptMode?: ScriptMode;
  speaker: string;
  speakerSource: SpeakerSource;
  manualBroll: string | null;
  highlightPhrases: string[];
  highlightSource: HighlightSource;
  brollPlan: PlannedBroll | null;
  brollPlans?: PlannedBroll[];
};

export type RenderedBroll = {
  url: string;
  start: number;
  end: number;
  sourceDurationSec?: number;
  source: BrollSource;
  mediaType: BrollMediaType;
  query?: string;
  title?: string;
  anchorPhrase?: string | null;
  attributionUrl?: string;
  attributionSource?: string;
  /** Immutable curated-library provenance used by the Exclusive production gate. */
  libraryClipId?: string;
  sourceManifest?: string;
  rightsStatus?: string;
  allowedUse?: string;
  qaStatus?: string;
  approvalBasis?: "clip_qa" | "production_metadata" | "manifest_policy";
  /** Final resolved slot provenance. Exclusive production requires its AI
   * contribution to be a concept visual, never merely a generated asset with
   * an ambiguous title or query. */
  sopSlotType?: PlannedBroll["sopSlotType"];
  /** All roles granted by the source manifest, not only the role requested by
   * this render. A clip that is also CTA/product material must never satisfy
   * the required non-promotional gallery contribution. */
  librarySlotTypes?: Array<NonNullable<PlannedBroll["sopSlotType"]>>;
  /** Category of a local reaction asset, used to avoid repeating the same meme across segments. */
  reactionCategory?: string;
};

/**
 * A fully rendered segment with audio, timings, and optional B-roll.
 */
export type RenderedSegment = {
  id: string;
  lineNumber: number;
  text: string;
  scriptMode?: ScriptMode;
  speaker: string;
  speakerSource: SpeakerSource;
  highlightPhrases: string[];
  highlightSource: HighlightSource;
  audioUrl: string;
  durationSec: number;
  broll: RenderedBroll | null;
  brolls?: RenderedBroll[];
  words: Word[];
};

/**
 * The full response from POST /api/generate.
 */
export type GenerateResponse = {
  fps: 30;
  companyId: CompanyId;
  companyAssetFolder: string;
  /** Exact server-owned per-speaker rates used by both the seconds-to-frames
   * conversion and the final audio mix. */
  playbackRates?: Record<string, number>;
  scriptMode?: ScriptMode;
  background: SelectedBackgroundVideo | null;
  visualStyle?: CreativeVisualStyle;
  /** The server-rebuilt visual plan used for this exact generation. Workbook
   * contracts are input eligibility metadata and must not be used to audit
   * the rendered output after this authority has been issued. */
  authoritativeQualityContract?: ExclusiveVisualContractAuthority;
  segments: RenderedSegment[];
  qualityReport?: {
    brollSkipped: Array<{
      lineNumber: number;
      reason: string;
    }>;
    ttsNormalizations: Array<{
      lineNumber: number;
      changes: string[];
    }>;
    captionWarnings: Array<{
      lineNumber: number;
      warning: string;
    }>;
    captionCoverage?: {
      coveragePercent: number;
      gapFrames: number;
      emptyCaptionSegments: number;
    };
    brollAssetQa?: {
      status: "pass" | "needs_review" | "fail";
      score: number;
      issues: Array<{
        severity: "warning" | "error";
        lineNumber: number;
        slotType: string;
        message: string;
        asset?: {
          url: string;
          source: BrollSource;
          mediaType: BrollMediaType;
          title?: string;
          attributionUrl?: string;
          attributionSource?: string;
        };
      }>;
      checkedSlots: number;
      attachedAssets: Array<{
        lineNumber: number;
        slotType: string;
        url: string;
        source: BrollSource;
        mediaType: BrollMediaType;
        title?: string;
        attributionUrl?: string;
        attributionSource?: string;
      }>;
    };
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
    creativeDiversity?: {
      profileSlot: number;
      creativeFingerprint?: string;
      creativeDiversityScore?: number;
      duplicateRisk?: DuplicateRisk;
      backgroundId?: string | null;
      layout?: string;
      characterPreset?: string;
      stewieAssetVariant?: string;
      stewieAssetFile?: string;
      voiceVariation?: string;
      brollStyle?: string;
    };
    sopCompliance?: {
      status: "pass" | "needs_review" | "fail";
      issues: Array<{
        area: "script" | "broll";
        severity: "warning" | "error";
        message: string;
        lineNumber?: number;
      }>;
      script: {
        status: "pass" | "needs_review" | "fail";
        scriptMode: ScriptMode;
        productPlacementPct: number | null;
        firstProductLineNumber: number | null;
        ctaKeyword: string | null;
        lines: Array<{
          lineNumber: number;
          label: string;
          claimType: "sourced" | "official" | "opinion" | "no_claim";
          sourceRequired: boolean;
        }>;
      };
      broll: {
        status: "pass" | "needs_review" | "fail";
        distribution: {
          score: number;
          grade: "excellent" | "good" | "needs_work" | "poor";
          scriptMode: ScriptMode;
          slotCount: number;
          counts: Record<string, number>;
          percentages: Record<string, number>;
          modeCounts: Record<string, number>;
          modePercentages: Record<string, number>;
          strengths: string[];
          weaknesses: string[];
          notes: string[];
        };
        slots: Array<{
          lineNumber: number;
          sopSlotType: string;
          visualType: string;
          sourceRequired: boolean;
          generatedProofRisk: boolean;
          productAssetRisk: boolean;
          reuseReason?: PlannedBroll["reuseReason"];
        }>;
      };
    };
  };
};

export type FrameWord = {
  text: string;
  startFrame: number;
  endFrame: number;
  highlighted?: boolean;
  highlightColor?: string;
};

export type FrameCaptionGroup = {
  text: string;
  startFrame: number;
  endFrame: number;
  words: FrameWord[];
  layout: {
    fontSize: number;
    lines: string[];
    tooDense?: boolean;
    yPercent?: number;
    xPercent?: number;
    maxWidth?: number;
    textAlign?: "left" | "center" | "right";
    anchor?: "left" | "center" | "right";
    themeId?: CaptionPaletteId;
    animationId?: CaptionAnimationId;
  };
};

export type FrameBroll = Omit<RenderedBroll, "start" | "end"> & {
  startFrame: number;
  endFrame: number;
  /** Set on spanning brolls (rendered in the composition-level track with
   * ABSOLUTE frames): lifts BRollLayer's per-slot display cap so one long
   * clip can hold across two lines. */
  spanning?: boolean;
};

export type BeatFunction =
  | "hook"
  | "claim"
  | "proof"
  | "contrast"
  | "limitation"
  | "verdict"
  | "cta";

export type EvidenceCardType =
  | "conflict_card"
  | "price_card"
  | "spec_card"
  | "benchmark_card"
  | "source_card"
  | "comparison_card"
  | "limitation_card"
  | "verdict_card"
  | "cta_card"
  | "none";

/** Visual/evidence burden for a spoken beat. `sourceRequired` remains on the
 * persisted card for backwards compatibility, but only `literal_source`
 * should set it to true. */
export type EvidenceExpectation =
  | "semantic"
  | "official_product"
  | "literal_source"
  | "cta";

export type BeatSfxTrigger =
  | "broll_in"
  | "number_hit"
  | "contrast_turn"
  | "verdict_hit"
  | "cta_hit"
  | "none";

export type BeatTimelineBeat = {
  id: string;
  lineNumber: number;
  speaker: string;
  function: BeatFunction;
  spokenText: string;
  captionKeywords: string[];
  emphasisWords: string[];
  microEdit?: string;
  startSec: number;
  durationSec: number;
  evidenceCard: {
    type: EvidenceCardType;
    title: string;
    lines: string[];
    /** Optional so historical persisted render props remain readable. */
    expectation?: EvidenceExpectation;
    sourceRequired: boolean;
    assetUrl?: string;
  };
  sfx: {
    trigger: BeatSfxTrigger;
    type: SfxEvent["type"];
    reason: string;
  };
  audio: {
    targetWpm: number;
    emotion: "panic" | "skeptical" | "matter_of_fact" | "confident" | "warning" | "cta";
    maxPauseMs: number;
    playbackRate: number;
  };
};

export type BeatTimeline = {
  version: "1.0";
  source: "script_compiler" | "manual";
  target: {
    wpmMin: number;
    wpmMax: number;
    beatDurationSecMin: number;
    beatDurationSecMax: number;
    maxSilentGapSec: number;
    targetEvidenceCards: [number, number];
    targetSfxEvents: [number, number];
  };
  beats: BeatTimelineBeat[];
};

export type SfxEvent = {
  frame: number;
  type: "card_pop" | "hit" | "whoosh" | "impact" | "cta_pop" | "transition_pop";
  volume: number;
  assetPath?: string;
  reason: string;
};

export type MusicBed = {
  enabled: boolean;
  assetPath?: string;
  volume: number;
  ducking?: {
    enabled: boolean;
    voiceActiveVolume: number;
    noVoiceVolume: number;
  };
};

export type ViralQaReport = {
  status: "pass" | "needs_review" | "fail";
  score: number;
  metrics: {
    totalDurationSec: number;
    wordCount: number;
    estimatedWpm: number;
    beatCount: number;
    evidenceCardCount: number;
    sfxEventCount: number;
    maxBeatDurationSec: number;
    maxBrollGapSec: number;
    maxCaptionWords: number;
    ctaPresent: boolean;
  };
  issues: Array<{
    severity: "warning" | "error";
    message: string;
    beatId?: string;
  }>;
};

export type TwelveLabsGateIssueType =
  | "broll_mismatch"
  | "generic_visual"
  | "caption_unreadable"
  | "caption_blocking"
  | "hook_weak"
  | "cta_missing"
  | "cta_unclear"
  | "audio_desync"
  | "background_distracting"
  | "brand_mismatch"
  | "background_leak"
  | "subtitle_leak"
  | "character_leak"
  | "creator_identity_leak"
  | "wrong_region"
  | "overtrimmed"
  | "undertrimmed"
  | "missing_material"
  | "other";

export type TwelveLabsGateSuggestedAction =
  | "replace_broll"
  | "rewrite_line"
  | "adjust_captions"
  | "adjust_music"
  | "manual_review"
  | "none";

export type TwelveLabsGateIssue = {
  startSec: number;
  endSec: number;
  type: TwelveLabsGateIssueType;
  severity: "low" | "medium" | "high";
  lineNumber?: number;
  evidence: string;
  suggestedAction: TwelveLabsGateSuggestedAction;
};

export type TwelveLabsGateChecks = {
  hookClearIn2s: boolean;
  scriptMatchesVisuals: boolean;
  captionsReadable: boolean;
  ctaVisible: boolean;
  brandSafe: boolean;
  musicNotOverpowering: boolean;
  backgroundNotDistracting: boolean;
  looksPublishReady: boolean;
};

/**
 * Post-render semantic QA verdict from the Twelve Labs Pegasus final gate.
 * Persisted as a sidecar JSON next to the rendered MP4; `status` other than
 * "completed" means the video was NOT analyzed (missing key, budget, error)
 * and must never be treated as a pass or a fail by consumers.
 */
export type TwelveLabsGateReport = {
  status: "completed" | "not_run" | "error";
  reason?: string;
  publishScore?: number;
  decision?: "pass" | "repair" | "fail";
  summary?: string;
  issues: TwelveLabsGateIssue[];
  checks?: TwelveLabsGateChecks;
  meta?: {
    model: string;
    videoSha256: string;
    videoSizeBytes?: number;
    analyzedAt: string;
    proxyBytes?: number;
    videoDurationSec?: number;
  };
};

/**
 * A frame-space segment used by Remotion.
 */
export type FrameSegment = {
  id: string;
  lineNumber: number;
  text: string;
  scriptMode?: ScriptMode;
  speaker: string;
  audioUrl: string;
  audioPlaybackRate?: number;
  durationInFrames: number;
  broll: FrameBroll | null;
  brolls?: FrameBroll[];
  words: FrameWord[];
  captionGroups: FrameCaptionGroup[];
};

export type MainCompositionInputProps = {
  fps: 30;
  companyId: CompanyId;
  companyAssetFolder: string;
  /** QA-only render variant: replace the gameplay background with a flat
   * neutral fill so the TwelveLabs gate judges panels/captions/characters
   * without background interference. Never set on delivered renders. */
  qaNeutralBackground?: boolean;
  /** Playbook cover frame filename (under assets/opening-frame/), resolved
   * server-side because the composition bundle cannot read playbooks. */
  openingFrameFile?: string;
  /** PARKOURFORGE_DIVERSIFY_OPENING (auto-attribution design §1): serialized
   * into props — not read from env in the composition — so renders stay
   * reproducible from the persisted props alone. Absent/false = legacy
   * byte-identical behavior. Currently gates the creativeFingerprint term in
   * the character float-motion seed. */
  diversifyOpening?: boolean;
  assetBaseUrl?: string;
  disableAudio?: boolean;
  disableSfx?: boolean;
  scriptMode?: ScriptMode;
  beatTimeline?: BeatTimeline;
  musicBed?: MusicBed;
  sfxEvents?: SfxEvent[];
  background: SelectedBackgroundVideo | null;
  visualStyle?: CreativeVisualStyle;
  /** Persisted with props so render/cache/CLI audits bind to the same server
   * authority even after the original SSE connection has closed. */
  authoritativeQualityContract?: ExclusiveVisualContractAuthority;
  /** Repair renders may intentionally reuse the parent narration files.
   * Integrity audits bind those files to this explicit source variant. */
  audioSourceVariantId?: string;
  qualityReport?: GenerateResponse["qualityReport"] & {
    viralQa?: ViralQaReport;
  };
  segments: FrameSegment[];
  /** B-roll panels rendered in a composition-level track (ABSOLUTE frames),
   * so one clip can span two consecutive lines instead of resetting at the
   * segment boundary. Covered segments carry no per-segment panel. */
  spanningBrolls?: FrameBroll[];
};

export type LinkedinExtractRequest = {
  url: string;
};

export type SocialSourcePlatform = "linkedin" | "x" | "reddit" | "github" | "web" | "instagram";

export type LinkedinMediaItem = {
  type: string;
  url: string | null;
  thumbnailUrl: string | null;
};

export type LinkedinPost = {
  sourcePlatform?: SocialSourcePlatform;
  sourceUrl: string;
  canonicalUrl: string | null;
  authorName: string | null;
  authorHeadline: string | null;
  companyName: string | null;
  postText: string;
  postDate: string | null;
  reactionCount: number | null;
  commentCount: number | null;
  shareCount: number | null;
  media: LinkedinMediaItem[];
  raw: unknown;
};

export type SocialSourcePost = LinkedinPost;

export type SourceQualityGrade = "A" | "B" | "C" | "REJECT";
export type SourceVerificationLevel = "verified" | "weakVerified" | "rejected";
export type SourceContentType = "news" | "evergreen_advice" | "personal_story" | "brand_review";

export type SourceQualityResult = {
  grade: SourceQualityGrade;
  verificationLevel: SourceVerificationLevel;
  sourceType: SourceContentType;
  issues: string[];
  warnings: string[];
  hardFacts: {
    numbers: string[];
    namedEntities: string[];
    timeAnchors: string[];
    sourceUrls: string[];
  };
};

export type LinkedinExtractResponse = {
  post: LinkedinPost;
};

export type ScriptQualityV2Report = {
  ok: boolean;
  score: number;
  readyToRender: boolean;
  hookScore: number;
  sourceGroundingScore: number;
  sourceFidelityScore?: number;
  actionabilityScore?: number;
  voiceScore: number;
  punchlineScore: number;
  tierFitScore: number;
  captionScore: number;
  dmScore: number;
  keywordScore: number;
  pacingScore?: number;
  firstThreeSecondsScore?: number;
  socialResponseScore?: number;
  viralPotentialScore?: number;
  viralCandidate?: boolean;
  issues: string[];
  notes: string;
};

export type ViralScriptVariant = {
  id: string;
  angle: string;
  title: string;
  hook: string;
  script: string;
  caption: string;
  dmTemplate?: string;
  cta: string;
  visualBeats: string[];
  score: number;
  naturalnessScore?: number;
  naturalnessReason?: string;
  keyword?: string;
  placementTier?: "A" | "B" | "C" | "D";
  scriptQualityReport?: ScriptQualityV2Report;
  readyToRender?: boolean;
  viralPotentialScore?: number;
  firstThreeSecondsScore?: number;
  socialResponseScore?: number;
  viralCandidate?: boolean;
  rejectReason?: string;
};

export type ViralRewriteRequest = {
  companyId: CompanyId;
  post: SocialSourcePost;
  mode?: "full" | "hooks-only";
  intensity?: "normal" | "aggressive";
  scriptMode?: ScriptMode;
};

export type ManualLinkedinPostInput = {
  sourceUrl?: string | null;
  authorName?: string | null;
  authorHeadline?: string | null;
  companyName?: string | null;
  postDate?: string | null;
  postText: string;
};

export type ViralRewriteAcceptedResponse = {
  kind: "accepted";
  companyId: CompanyId;
  scriptMode?: ScriptMode;
  originalPost: SocialSourcePost;
  recommendedVariantId: string;
  variants: ViralScriptVariant[];
  bridgePlan?: BridgePlan;
  bridgeWarning?: string;
  sourceQuality?: SourceQualityResult;
};

export type ViralRewriteRejectedResponse = {
  kind: "rejected";
  companyId: CompanyId;
  scriptMode?: ScriptMode;
  originalPost: SocialSourcePost;
  reason: "forced-bridge" | "source-quality";
  bridgePlan?: BridgePlan;
  sourceQuality?: SourceQualityResult;
  scriptQualitySummary?: string;
};

export type ViralRewriteResponse =
  | ViralRewriteAcceptedResponse
  | ViralRewriteRejectedResponse;

export type HistoryEntry = {
  id: string;
  createdAt: string;
  companyId: CompanyId;
  sourceUrl: string | null;
  authorName: string | null;
  companyName: string | null;
  postText: string;
  recommendedVariantId: string | null;
  variants: ViralScriptVariant[];
  selectedScript: string | null;
  renderedAt: string | null;
  outputFile: string | null;
};

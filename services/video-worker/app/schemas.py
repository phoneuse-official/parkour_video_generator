from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class IntakeRequest(BaseModel):
    value: str


class JobCreateRequest(BaseModel):
    sourceVideos: list[dict[str, Any]]
    selectedCharacterIds: list[str]
    subtitleTemplateId: str
    subtitlePosition: str
    variantCount: int = 1
    variationStrategy: str = "balanced"
    projectMode: str = "growth"
    videoStyleId: str = "educational"
    scriptInputMode: str = "topic"
    productName: str = ""
    productSummary: str = ""
    productUrl: str = ""
    targetAudience: str = ""
    ctaText: str = ""
    hardAdId: str = ""
    # Optional server-visible identity for durable automation. Interactive
    # requests leave these blank. A non-empty request key is one Remix master,
    # allowing a crashed/restarted daily reconciler to replay without creating
    # or charging for a duplicate source claim.
    requestKey: str = ""
    companyId: str = ""
    batchDayKey: str = ""
    # A growth master can declare its complete downstream delivery count.
    # Completion consumes this target atomically; 0 preserves the interactive
    # one-off behaviour and avoids surprising fan-out for ordinary requests.
    batchVariantTarget: int = Field(default=0, ge=0, le=100)
    # Optional staged release for automated production. When non-zero, only
    # this many variants are admitted first; all must complete before the
    # declared target is filled. It is immutable with the request key.
    batchVariantCanary: int = Field(default=0, ge=0, le=10)


class BatchVariantsRequest(BaseModel):
    count: int = 3
    subtitleTemplateId: str = ""
    subtitlePosition: str = ""
    selectedCharacterIds: list[str] = Field(default_factory=list)
    hardAdId: str = ""


class JobParentRenameRequest(BaseModel):
    title: str
    jobIds: list[str] = Field(default_factory=list)


class JobBatchActionRequest(BaseModel):
    jobIds: list[str] = Field(default_factory=list)
    action: str


class JobBatchDeleteRequest(BaseModel):
    jobIds: list[str] = Field(default_factory=list)


class HardAdUpdateRequest(BaseModel):
    label: str | None = None
    brand: str | None = None
    variant: str | None = None
    enabled: bool | None = None


class FixSegmentsRequest(BaseModel):
    segments: list[dict[str, Any]] = Field(default_factory=list)
    force_recompose: bool = False
    artifact_binding: dict[str, Any] | None = None


class PageCaptureRequest(BaseModel):
    url: str
    device: str = "Desktop Chrome"
    waitMs: int = 1500


class EditorStateRequest(BaseModel):
    plan: dict[str, Any] | None = None
    bridge: dict[str, Any] | None = None
    sceneMedia: list[dict[str, Any]] = []
    assets: list[dict[str, Any]] = []
    ttsSettings: dict[str, Any] | None = None
    referenceSource: dict[str, Any] | None = None
    sourceLog: list[dict[str, Any]] = []


class SceneAudioPreviewRequest(BaseModel):
    sceneIndex: int
    mode: str = ""
    speed: float = 1.0
    voiceId: str = ""


class SceneVideoPreviewRequest(BaseModel):
    sceneIndex: int


class VoiceMatchRequest(BaseModel):
    force: bool = False


class WorkerHeartbeatRequest(BaseModel):
    workerId: str
    hostname: str = ""
    version: str = ""
    currentJobId: str = ""
    capacity: int = 1
    freeDiskGb: float | None = None


class WorkerClaimRequest(BaseModel):
    workerId: str
    lane: str = "any"


class WorkerProgressRequest(BaseModel):
    workerId: str
    phase: str = ""
    progress: int | None = None
    # Accepted for compatibility but no longer persisted anywhere (A4):
    # progress narration must never be written to error_message.
    message: str = ""
    # Exclusive-pipeline persistence (A2): the Node worker checkpoints the
    # accepted script/contract/provenance and the durable pre-POST spend
    # marker through this channel.
    script: dict[str, Any] | None = None
    contract: dict[str, Any] | None = None
    provenance: dict[str, Any] | None = None
    generatePostIntent: bool | None = None
    batchDayKey: str = ""


class WorkerCompleteRequest(BaseModel):
    workerId: str
    finalUploadPath: str = ""
    bundleUploadPath: str = ""
    phase: str = "Ready to review"
    # Exclusive pipeline only: the resident Node worker renders onto the same
    # filesystem, so completion carries a server-local path instead of an
    # uploaded bundle.
    finalPath: str = ""


class ExclusiveJobsCreateRequest(BaseModel):
    companyId: str
    count: int = 1
    requestKey: str = ""
    title: str = ""
    batchDayKey: str = ""


class WorkerFailRequest(BaseModel):
    workerId: str
    phase: str = "Worker failed"
    error: str


class StorageCleanupRequest(BaseModel):
    dryRun: bool = False
    cleanCompleted: bool = True
    cleanOrphans: bool = True
    ignoreRootGrace: bool = True


class SoftAdLearningRequest(BaseModel):
    platform: str = "instagram"
    seedAccounts: list[str] = Field(default_factory=list)
    seedUrls: list[str] = Field(default_factory=list)
    keywords: list[str] = Field(default_factory=list)
    sellerProductsByAccount: dict[str, str] = Field(default_factory=dict)
    inputRecords: list[dict[str, Any]] = Field(default_factory=list)
    inputJsonPaths: list[str] = Field(default_factory=list)
    maxCandidatesPerRun: int = 30
    maxDownloadsPerRun: int = 10
    maxKeywordSearchPages: int = 1
    minPrimaryMetric: int = 30_000
    approvalRequired: bool = True
    downloadVideos: bool = True
    keepVideos: bool = False
    allowNetwork: bool = True


class SoftAdPatternReviewRequest(BaseModel):
    patternIds: list[str] = Field(default_factory=list)
    approveAll: bool = False
    force: bool = False


class SoftAdVisualReviewItem(BaseModel):
    patternId: str
    visualReviewStatus: str = "reviewed"
    notes: str = ""
    evidence: dict[str, Any] = Field(default_factory=dict)
    updates: dict[str, Any] = Field(default_factory=dict)


class SoftAdVisualReviewRequest(BaseModel):
    reviews: list[SoftAdVisualReviewItem] = Field(default_factory=list)

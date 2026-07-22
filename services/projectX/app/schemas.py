from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator


class BoundaryModel(BaseModel):
    model_config = ConfigDict(extra="allow", coerce_numbers_to_str=True)


class PlanScene(BoundaryModel):
    line: str | None = Field(default=None, max_length=20_000)
    speaker: str | None = Field(default=None, max_length=80)
    purpose: str | None = Field(default=None, max_length=200)
    start: float | int | None = Field(default=None, ge=0)
    end: float | int | None = Field(default=None, ge=0)
    duration: float | int | None = Field(default=None, ge=0)
    sourceSegments: list[dict[str, Any]] | None = Field(default=None, max_length=100)


class RenderPlan(BoundaryModel):
    scenes: list[PlanScene] = Field(default_factory=list, max_length=500)
    topic: str | None = Field(default=None, max_length=20_000)
    bridge: dict[str, Any] | None = None
    reference: dict[str, Any] | None = None


class MediaAsset(BoundaryModel):
    id: str | int | None = None
    filename: str | None = Field(default=None, max_length=500)
    mediaType: str | None = Field(default=None, max_length=200)
    url: str | None = Field(default=None, max_length=20_000)
    path: str | None = Field(default=None, max_length=20_000)
    previewImageUrl: str | None = Field(default=None, max_length=20_000)


class SceneMedia(BoundaryModel):
    sceneIndex: int | None = Field(default=None, ge=0, le=499)
    assetId: str | int | None = None
    placement: str | None = Field(default=None, max_length=100)
    path: str | None = Field(default=None, max_length=20_000)
    mediaType: str | None = Field(default=None, max_length=200)


def _validated_plan(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("plan must be an object")
    RenderPlan.model_validate(value)
    return value


def _validated_assets(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise ValueError("assets must be a list")
    if len(value) > 2_000:
        raise ValueError("assets exceeds the maximum of 2000 items")
    for item in value:
        if not isinstance(item, dict):
            raise ValueError("each asset must be an object")
        MediaAsset.model_validate(item)
    return value


def _validated_scene_media(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise ValueError("sceneMedia must be a list")
    if len(value) > 500:
        raise ValueError("sceneMedia exceeds the maximum of 500 items")
    for item in value:
        if not isinstance(item, dict):
            raise ValueError("each sceneMedia item must be an object")
        SceneMedia.model_validate(item)
    return value


class AdBrief(BaseModel):
    productName: str = ""
    productSummary: str = ""
    productUrl: str = ""
    targetAudience: str = ""
    ctaText: str = ""
    assetIds: list[str] = Field(default_factory=list)


class ScriptPlanRequest(BaseModel):
    inputMode: str
    topic: str = ""
    scriptText: str = ""
    projectMode: str = "growth"
    styleId: str = "educational"
    durationId: str = "30"
    scriptIntent: str = "auto"
    adBrief: AdBrief | None = None


class ReferencePlanRequest(BaseModel):
    sourceUrl: str = ""
    referenceAssetId: str = ""
    assets: list[dict[str, Any]] = Field(default_factory=list)
    projectMode: str = "growth"
    styleId: str = "educational"
    durationId: str = "30"
    adBrief: AdBrief | None = None

    _validate_assets = field_validator("assets", mode="before")(_validated_assets)


class TtsPreviewRequest(BaseModel):
    characterId: str = ""
    voice_id: str = ""
    text: str
    speed: float | None = None


class RenderRequest(BaseModel):
    plan: dict[str, Any]
    backgroundIndex: int = 0
    assets: list[dict[str, Any]] = Field(default_factory=list)
    adBrief: dict[str, Any] | None = None
    projectMode: str = "growth"
    sceneMedia: list[dict[str, Any]] = Field(default_factory=list)
    directorQa: dict[str, Any] | None = None
    forceRenderWeak: bool = False
    subtitleTemplateId: str = "signal-yellow"
    subtitlePosition: str = "center"
    referenceAudioMode: str = "paced"
    characterId: str = "peter"
    scriptInputMode: str = "topic"
    ttsSettings: dict[str, Any] = Field(default_factory=dict)
    soundEffectsEnabled: bool = True

    _validate_plan = field_validator("plan", mode="before")(_validated_plan)
    _validate_assets = field_validator("assets", mode="before")(_validated_assets)
    _validate_scene_media = field_validator("sceneMedia", mode="before")(_validated_scene_media)


class NeuralScoreRequest(BaseModel):
    videoPath: str
    script: str = ""
    plan: dict[str, Any] | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class BatchTaskVariantsRequest(BaseModel):
    count: int = 3
    subtitleTemplateId: str = ""
    subtitlePosition: str = ""


class PageCaptureRequest(BaseModel):
    url: str
    device: str = "desktop"


class AssetSearchRequest(BaseModel):
    query: str
    provider: str = "gpt_search"
    count: int = 6
    searchMode: str = "mixed"


class ImportUrlRequest(BaseModel):
    url: str
    mode: str = "image"
    device: str = "desktop"


class SearchImportRequest(BaseModel):
    query: str
    provider: str = "gpt_search"
    importMode: str = "image"
    count: int = 6
    autoImportCount: int = 2
    searchMode: str = "mixed"


class AiImageRequest(BaseModel):
    prompt: str
    sceneLine: str = ""
    scenePurpose: str = ""
    sceneType: str = "concept"


class AiVideoRequest(BaseModel):
    prompt: str
    sceneLine: str = ""
    scenePurpose: str = ""
    sceneType: str = "concept"
    duration: int = 4


class AutoAssetRequest(BaseModel):
    topic: str = ""
    plan: dict[str, Any] | None = None
    provider: str = "gpt_search"
    autoImportCount: int = 3
    searchMode: str = "mixed"
    sceneEngineMode: str = "fast"
    inputMode: str = "topic"
    styleId: str = "educational"
    durationId: str = "30"
    backgroundIndex: int = 0
    characterId: str = "peter"
    referenceAudioMode: str = "paced"
    soundEffectsEnabled: bool = True
    assets: list[dict[str, Any]] = Field(default_factory=list)
    projectMode: str = "growth"
    adBrief: dict[str, Any] | None = None

    @field_validator("plan", mode="before")
    @classmethod
    def validate_optional_plan(cls, value: Any) -> dict[str, Any] | None:
        return None if value is None else _validated_plan(value)

    _validate_assets = field_validator("assets", mode="before")(_validated_assets)


class MediaPlanRequest(BaseModel):
    plan: dict[str, Any]
    assets: list[dict[str, Any]] = Field(default_factory=list)
    adBrief: dict[str, Any] | None = None
    sceneMedia: list[dict[str, Any]] = Field(default_factory=list)

    _validate_plan = field_validator("plan", mode="before")(_validated_plan)
    _validate_assets = field_validator("assets", mode="before")(_validated_assets)
    _validate_scene_media = field_validator("sceneMedia", mode="before")(_validated_scene_media)


class ScriptHooksRequest(BaseModel):
    topic: str = ""
    scriptText: str = ""
    inputMode: str = "topic"
    styleId: str = "educational"
    durationId: str = "30"
    currentScenes: list[dict[str, Any]] = Field(default_factory=list)

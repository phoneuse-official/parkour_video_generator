from __future__ import annotations

from typing import Any

from pydantic import BaseModel


class AdBrief(BaseModel):
    productName: str = ""
    productSummary: str = ""
    productUrl: str = ""
    targetAudience: str = ""
    ctaText: str = ""
    assetIds: list[str] = []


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
    assets: list[dict[str, Any]] = []
    projectMode: str = "growth"
    styleId: str = "educational"
    durationId: str = "30"
    adBrief: AdBrief | None = None


class TtsPreviewRequest(BaseModel):
    characterId: str = ""
    voice_id: str = ""
    text: str
    speed: float | None = None


class RenderRequest(BaseModel):
    plan: dict[str, Any]
    backgroundIndex: int = 0
    assets: list[dict[str, Any]] = []
    adBrief: dict[str, Any] | None = None
    projectMode: str = "growth"
    sceneMedia: list[dict[str, Any]] = []
    directorQa: dict[str, Any] | None = None
    forceRenderWeak: bool = False
    subtitleTemplateId: str = "signal-yellow"
    subtitlePosition: str = "center"
    referenceAudioMode: str = "paced"
    characterId: str = "peter"
    scriptInputMode: str = "topic"
    ttsSettings: dict[str, Any] = {}
    soundEffectsEnabled: bool = True


class NeuralScoreRequest(BaseModel):
    videoPath: str
    script: str = ""
    plan: dict[str, Any] | None = None
    metadata: dict[str, Any] = {}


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
    assets: list[dict[str, Any]] = []
    projectMode: str = "growth"
    adBrief: dict[str, Any] | None = None


class MediaPlanRequest(BaseModel):
    plan: dict[str, Any]
    assets: list[dict[str, Any]] = []
    adBrief: dict[str, Any] | None = None
    sceneMedia: list[dict[str, Any]] = []


class ScriptHooksRequest(BaseModel):
    topic: str = ""
    scriptText: str = ""
    inputMode: str = "topic"
    styleId: str = "educational"
    durationId: str = "30"
    currentScenes: list[dict[str, Any]] = []

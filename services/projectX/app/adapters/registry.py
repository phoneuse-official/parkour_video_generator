from __future__ import annotations

from typing import Any

from .base_adapter import SceneAdapter
from .levels_fyi_adapter import LevelsFyiAdapter


ADAPTERS: list[SceneAdapter] = [
    LevelsFyiAdapter(),
]


def resolve_adapter(topic: str, scene: dict[str, Any], directive: dict[str, Any]) -> SceneAdapter | None:
    """Find the first adapter that can handle this scene, or None."""
    for adapter in ADAPTERS:
        if adapter.can_handle(topic, scene, directive):
            return adapter
    return None

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any


class SceneAdapter(ABC):
    """Base class for domain-specific scene adapters.

    Each adapter encapsulates product-specific URL building, query generation,
    and directive adaptation logic that should NOT live in the core engine.
    """

    @property
    @abstractmethod
    def identifier(self) -> str:
        """Return a string identifier for this adapter (e.g. 'levels_fyi')."""

    @abstractmethod
    def can_handle(self, topic: str, scene: dict[str, Any], directive: dict[str, Any]) -> bool:
        """Return True if this adapter should handle the given scene."""

    @abstractmethod
    def adapt_directive(self, directive: dict[str, Any], scene: dict[str, Any], topic: str) -> dict[str, Any]:
        """Modify the directive with domain-specific strategy, URLs, etc."""

    def build_extra_retrieval_queries(
        self,
        scene: dict[str, Any],
        directive: dict[str, Any],
        *,
        topic: str = "",
        required_terms: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        """Return additional retrieval attempts specific to this adapter.

        Each item: {"strategy": str, "query": str, "importMode": str, "searchMode": str}
        Default returns empty list — override in subclass if needed.
        """
        return []

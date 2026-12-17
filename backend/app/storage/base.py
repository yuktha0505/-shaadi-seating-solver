"""Storage abstraction for versioned seating plans (in-memory for Phase 2; DynamoDB/S3 planned)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Dict, Optional

from app.models.domain import StoredSeatingPlan


class SeatingPlanStore(ABC):
    """Abstract repository interface for persisting versioned seating plans."""

    @abstractmethod
    def save_plan(self, plan: StoredSeatingPlan) -> None:
        """Persist a seating plan snapshot."""

    @abstractmethod
    def get_plan(self, plan_id: str) -> Optional[StoredSeatingPlan]:
        """Retrieve a deep copy of a persisted seating plan by ID."""

    @abstractmethod
    def clear(self) -> None:
        """Clear stored plans (primarily for isolated tests)."""


class InMemoryPlanStore(SeatingPlanStore):
    """
    In-memory versioned plan store for local development and tests.
    NOTE: Does NOT provide durable persistence across process restarts.
    """

    def __init__(self) -> None:
        self._store: Dict[str, StoredSeatingPlan] = {}

    def save_plan(self, plan: StoredSeatingPlan) -> None:
        self._store[plan.plan_id] = plan.model_copy(deep=True)

    def get_plan(self, plan_id: str) -> Optional[StoredSeatingPlan]:
        found = self._store.get(plan_id)
        return found.model_copy(deep=True) if found is not None else None

    def clear(self) -> None:
        self._store.clear()


_DEFAULT_STORE = InMemoryPlanStore()


def get_plan_store() -> SeatingPlanStore:
    """Return the active SeatingPlanStore singleton."""
    return _DEFAULT_STORE

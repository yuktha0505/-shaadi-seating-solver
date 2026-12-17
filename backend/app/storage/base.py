"""Storage abstraction and factory (in-memory for local/tests; DynamoDB for AWS persistence)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Dict, Optional

from app.core.config import get_settings
from app.models.domain import StoredSeatingPlan


class OptimisticConcurrencyError(RuntimeError):
    """Raised when a plan update conflicts with a newer stored version."""


class StorageServiceError(RuntimeError):
    """Raised when an underlying persistence operation fails or is throttled."""


class SeatingPlanStore(ABC):
    """Abstract repository interface for persisting versioned seating plans."""

    @abstractmethod
    def save_plan(
        self,
        plan: StoredSeatingPlan,
        expected_version: Optional[int] = None,
    ) -> None:
        """
        Persist a seating plan snapshot.

        If expected_version is None and plan.version == 1, enforces creation only
        (fails if plan_id already exists).
        If expected_version is provided, enforces optimistic concurrency check
        (current stored version must equal expected_version).
        """

    @abstractmethod
    def get_plan(self, plan_id: str) -> Optional[StoredSeatingPlan]:
        """Retrieve a deep copy of a persisted seating plan by ID."""

    @abstractmethod
    def clear(self) -> None:
        """Clear stored plans (supported for in-memory test isolation)."""


class InMemoryPlanStore(SeatingPlanStore):
    """
    In-memory versioned plan store for local development and tests.
    NOTE: Does NOT provide durable persistence across process restarts.
    """

    def __init__(self) -> None:
        self._store: Dict[str, StoredSeatingPlan] = {}

    def save_plan(
        self,
        plan: StoredSeatingPlan,
        expected_version: Optional[int] = None,
    ) -> None:
        existing = self._store.get(plan.plan_id)
        if expected_version is None:
            if plan.version == 1 and existing is not None:
                raise OptimisticConcurrencyError(
                    f"Plan '{plan.plan_id}' already exists (version={existing.version})."
                )
        else:
            if existing is None or existing.version != expected_version:
                actual = existing.version if existing is not None else None
                raise OptimisticConcurrencyError(
                    f"Concurrent modification on plan '{plan.plan_id}': "
                    f"expected version {expected_version}, found {actual}."
                )
        self._store[plan.plan_id] = plan.model_copy(deep=True)

    def get_plan(self, plan_id: str) -> Optional[StoredSeatingPlan]:
        found = self._store.get(plan_id)
        return found.model_copy(deep=True) if found is not None else None

    def clear(self) -> None:
        self._store.clear()


_MEMORY_STORE = InMemoryPlanStore()
_DYNAMODB_STORE: Optional[SeatingPlanStore] = None


def get_plan_store() -> SeatingPlanStore:
    """Return the configured SeatingPlanStore based on STORAGE_BACKEND."""
    global _DYNAMODB_STORE
    settings = get_settings()
    if settings.storage_backend.lower() == "dynamodb":
        if _DYNAMODB_STORE is None:
            from app.storage.dynamodb_store import DynamoDBPlanStore

            _DYNAMODB_STORE = DynamoDBPlanStore(table_name=settings.aws_dynamodb_table)
        return _DYNAMODB_STORE
    return _MEMORY_STORE


def reset_plan_store_cache() -> None:
    """Reset cached stores (useful when switching settings in tests)."""
    global _DYNAMODB_STORE
    _DYNAMODB_STORE = None
    _MEMORY_STORE.clear()

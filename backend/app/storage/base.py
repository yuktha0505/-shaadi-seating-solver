"""Storage abstraction and factory (in-memory for local/tests; DynamoDB for AWS persistence)."""

from __future__ import annotations

from abc import ABC, abstractmethod
import threading
from typing import Dict, Optional

from app.core.config import get_settings
from app.models.domain import StoredSeatingPlan


class OptimisticConcurrencyError(RuntimeError):
    """Raised when a plan update conflicts with a newer stored version or revision."""


class StorageServiceError(RuntimeError):
    """Raised when an underlying persistence operation fails or is throttled."""


class SeatingPlanStore(ABC):
    """Abstract repository interface for persisting versioned seating plans."""

    @abstractmethod
    def save_plan(
        self,
        plan: StoredSeatingPlan,
        expected_version: Optional[int] = None,
        expected_revision: Optional[int] = None,
        expected_pending_proposal_id: Optional[str] = None,
        require_no_pending_proposal: bool = False,
    ) -> None:
        """
        Persist a seating plan snapshot atomically.

        If expected_version is None and expected_revision is None and plan.version == 1,
        enforces creation only (fails if plan_id already exists).
        If expected_version and/or expected_revision are provided, enforces optimistic
        concurrency checks and optional pending-proposal preconditions.
        """

    @abstractmethod
    def get_plan(self, plan_id: str) -> Optional[StoredSeatingPlan]:
        """Retrieve a deep copy of a persisted seating plan by ID."""

    @abstractmethod
    def clear(self) -> None:
        """Clear stored plans (supported for in-memory test isolation)."""


class InMemoryPlanStore(SeatingPlanStore):
    """
    Thread-safe in-memory versioned plan store for local development and tests.
    NOTE: Does NOT provide durable persistence across process restarts.
    """

    def __init__(self) -> None:
        self._store: Dict[str, StoredSeatingPlan] = {}
        self._lock = threading.RLock()

    def save_plan(
        self,
        plan: StoredSeatingPlan,
        expected_version: Optional[int] = None,
        expected_revision: Optional[int] = None,
        expected_pending_proposal_id: Optional[str] = None,
        require_no_pending_proposal: bool = False,
    ) -> None:
        if require_no_pending_proposal and expected_pending_proposal_id is not None:
            raise ValueError("Cannot require both no pending proposal and a specific expected_pending_proposal_id.")

        with self._lock:
            existing = self._store.get(plan.plan_id)
            if expected_version is None and expected_revision is None:
                if plan.version != 1 or plan.revision != 1:
                    raise OptimisticConcurrencyError(
                        f"Creating plan '{plan.plan_id}' requires version=1 and revision=1, "
                        f"got version={plan.version}, revision={plan.revision}."
                    )
                if existing is not None:
                    raise OptimisticConcurrencyError(
                        f"Plan '{plan.plan_id}' already exists (version={existing.version}, revision={existing.revision})."
                    )
            else:
                if existing is None:
                    raise OptimisticConcurrencyError(
                        f"Concurrent modification on plan '{plan.plan_id}': plan does not exist."
                    )
                if expected_version is not None and existing.version != expected_version:
                    raise OptimisticConcurrencyError(
                        f"Concurrent modification on plan '{plan.plan_id}': "
                        f"expected version {expected_version}, found {existing.version}."
                    )
                if expected_revision is not None and existing.revision != expected_revision:
                    raise OptimisticConcurrencyError(
                        f"Concurrent modification on plan '{plan.plan_id}': "
                        f"expected revision {expected_revision}, found {existing.revision}."
                    )

            actual_pid = (
                existing.pending_cold_wave_proposal.proposal_id
                if existing is not None and existing.pending_cold_wave_proposal is not None
                else None
            )
            if require_no_pending_proposal and actual_pid is not None:
                raise OptimisticConcurrencyError(
                    f"Plan '{plan.plan_id}' already has pending Cold Wave proposal '{actual_pid}'."
                )
            if expected_pending_proposal_id is not None and actual_pid != expected_pending_proposal_id:
                raise OptimisticConcurrencyError(
                    f"Pending Cold Wave proposal mismatch on plan '{plan.plan_id}': "
                    f"expected '{expected_pending_proposal_id}', found '{actual_pid}'."
                )

            self._store[plan.plan_id] = plan.model_copy(deep=True)

    def get_plan(self, plan_id: str) -> Optional[StoredSeatingPlan]:
        with self._lock:
            found = self._store.get(plan_id)
            return found.model_copy(deep=True) if found is not None else None

    def clear(self) -> None:
        with self._lock:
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

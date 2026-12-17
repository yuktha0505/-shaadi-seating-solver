"""Storage abstraction prepared for Phase 2 AWS DynamoDB & S3 integration."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Dict, Optional

from app.models.domain import OptimizationResult


class SeatingPlanStore(ABC):
    """Abstract repository interface for persisting optimization plans."""

    @abstractmethod
    def save_plan(self, plan_id: str, result: OptimizationResult) -> None:
        """Persist an optimization result."""

    @abstractmethod
    def get_plan(self, plan_id: str) -> Optional[OptimizationResult]:
        """Retrieve a previously persisted optimization result."""


class InMemoryPlanStore(SeatingPlanStore):
    """Simple in-memory store used during Phase 1 local development and tests."""

    def __init__(self) -> None:
        self._store: Dict[str, OptimizationResult] = {}

    def save_plan(self, plan_id: str, result: OptimizationResult) -> None:
        self._store[plan_id] = result

    def get_plan(self, plan_id: str) -> Optional[OptimizationResult]:
        return self._store.get(plan_id)

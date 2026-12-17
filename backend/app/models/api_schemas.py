"""FastAPI request and response schemas."""

from __future__ import annotations

from typing import Dict, List, Optional
from pydantic import BaseModel, ConfigDict, Field

from app.models.domain import (
    Guest,
    OptimizationResult,
    PlanValidationReport,
    SeatingAssignment,
    Venue,
)


class HealthResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: str
    app_name: str
    version: str
    ortools_version: str
    storage_backend: str


class VenueValidateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    venue: Venue
    guests: Optional[List[Guest]] = None


class VenueMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    venue_id: str
    table_count: int
    total_capacity: int
    accessible_table_count: int
    accessible_wheelchair_slots: int
    warm_sheltered_seats: int
    cold_draught_seats: int
    vip_stage_seats: int


class VenueValidateResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    valid: bool
    metrics: VenueMetrics
    warnings: List[str] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)


class SeatingOptimizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    venue: Venue
    guests: List[Guest] = Field(..., min_length=1)
    time_limit_seconds: Optional[float] = Field(default=None, gt=0.01, le=60.0)
    num_workers: Optional[int] = Field(default=None, ge=1, le=16)


class SeatingValidateRequest(BaseModel):
    """Accepts either full SeatingAssignment objects or a simple guest_id -> table_id dict."""

    model_config = ConfigDict(extra="forbid")

    venue: Venue
    guests: List[Guest] = Field(..., min_length=1)
    assignments: Optional[List[SeatingAssignment]] = None
    guest_table_map: Optional[Dict[str, str]] = None


class SeatingValidateResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    venue_id: str
    validation_report: PlanValidationReport

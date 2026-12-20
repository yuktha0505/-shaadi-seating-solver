"""FastAPI request and response schemas."""

from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.domain import (
    ColdWaveProposal,
    Guest,
    OptimizationResult,
    PlanValidationReport,
    ReoptimizationResult,
    RsvpChangeRequest,
    SeatingAssignment,
    StoredSeatingPlan,
    ValidationStatus,
    Venue,
    ZoneOperationalState,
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


class CreatePlanRequest(BaseModel):
    """Request payload to create and persist an initial versioned seating plan."""

    model_config = ConfigDict(extra="forbid")

    plan_id: Optional[str] = None
    venue: Venue
    guests: List[Guest] = Field(..., min_length=1)
    time_limit_seconds: Optional[float] = Field(default=None, gt=0.01, le=60.0)
    num_workers: Optional[int] = Field(default=None, ge=1, le=16)


class RsvpStageResponse(BaseModel):
    """Response after validating and staging RSVP changes onto a stored plan."""

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    current_version: int
    current_revision: int = 1
    staged_changes: RsvpChangeRequest
    projected_active_guests: int
    added_count: int
    cancelled_count: int
    updated_count: int


class ReoptimizePlanRequest(BaseModel):
    """
    Request to reoptimize a stored plan with minimal perturbation.
    If rsvp_changes is omitted, consumes previously staged pending_rsvp_changes.
    """

    model_config = ConfigDict(extra="forbid")

    rsvp_changes: Optional[RsvpChangeRequest] = None
    minimize_movement: bool = True
    expected_revision: Optional[int] = Field(default=None, ge=1)
    time_limit_seconds: Optional[float] = Field(default=None, gt=0.01, le=60.0)
    num_workers: Optional[int] = Field(default=None, ge=1, le=16)


class GuestCsvUploadResponse(BaseModel):
    """Response returned after uploading a guest CSV file to private S3 storage."""

    model_config = ConfigDict(extra="forbid")

    s3_bucket: str
    s3_key: str
    row_count: int
    guests: List[Guest]
    warnings: List[str] = Field(default_factory=list)


class GuestImportRequest(BaseModel):
    """Import and validate guest records from either an S3 key or raw CSV text."""

    model_config = ConfigDict(extra="forbid")

    s3_key: Optional[str] = None
    csv_content: Optional[str] = None
    venue: Optional[Venue] = None


class GuestImportResponse(BaseModel):
    """Validated guest import result with optional venue compatibility warnings/errors."""

    model_config = ConfigDict(extra="forbid")

    valid: bool
    guest_count: int
    guests: List[Guest]
    warnings: List[str] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)


class ExportPlanRequest(BaseModel):
    """Request to export a stored seating plan to private S3 storage."""

    model_config = ConfigDict(extra="forbid")

    format: Literal["csv", "json"] = "csv"
    include_presigned_url: bool = True


class ExportPlanResponse(BaseModel):
    """Metadata and controlled download URL for an exported seating plan."""

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    version: int
    revision: int = 1
    format: Literal["csv", "json"]
    s3_bucket: str
    s3_key: str
    byte_size: int
    presigned_url: Optional[str] = None
    expires_in_seconds: Optional[int] = None


class PresignedDownloadResponse(BaseModel):
    """Short-lived presigned download response for an existing S3 export object."""

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    s3_key: str
    presigned_url: str
    expires_in_seconds: int


class ColdWaveProposeRequest(BaseModel):
    """Request payload to generate a pending Cold Wave incident proposal without altering active seating."""

    model_config = ConfigDict(extra="forbid")

    zone_id: str = Field(..., min_length=1)
    operational_state: ZoneOperationalState
    expected_revision: Optional[int] = Field(default=None, ge=1)
    allow_pin_override: bool = True
    time_limit_seconds: Optional[float] = Field(default=None, gt=0.01, le=60.0)
    num_workers: Optional[int] = Field(default=None, ge=1, le=16)

    @field_validator("zone_id")
    @classmethod
    def validate_zone_id_non_blank(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("zone_id must be a non-empty string.")
        return cleaned


class ColdWaveProposalResponse(BaseModel):
    """Result of Cold Wave incident proposal generation (persisted only when hard-valid)."""

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    proposal_created: bool
    current_version: int
    current_revision: int
    solver_status: str
    validation_status: ValidationStatus
    is_optimal_proven: bool
    stage_statuses: Dict[str, str] = Field(default_factory=dict)
    proposal: Optional[ColdWaveProposal] = None
    diagnostics: List[str] = Field(default_factory=list)


class ColdWaveDecisionRequest(BaseModel):
    """Request payload to atomically approve or reject the active pending Cold Wave proposal."""

    model_config = ConfigDict(extra="forbid")

    proposal_id: str = Field(..., min_length=1)
    expected_version: Optional[int] = Field(default=None, ge=1)
    expected_revision: Optional[int] = Field(default=None, ge=1)

    @field_validator("proposal_id")
    @classmethod
    def validate_proposal_id_non_blank(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("proposal_id must be a non-empty string.")
        return cleaned

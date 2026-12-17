"""API endpoints for Shaadi Seating Solver."""

from __future__ import annotations

import ortools
from fastapi import APIRouter, HTTPException

from app.core.config import get_settings
from app.models.api_schemas import (
    CreatePlanRequest,
    HealthResponse,
    ReoptimizePlanRequest,
    RsvpStageResponse,
    SeatingOptimizeRequest,
    SeatingValidateRequest,
    SeatingValidateResponse,
    VenueValidateRequest,
    VenueValidateResponse,
)
from app.models.domain import (
    OptimizationResult,
    ReoptimizationResult,
    RsvpChangeRequest,
    StoredSeatingPlan,
)
from app.services.seating_service import (
    PlanInfeasibleOrTimeoutError,
    PlanNotFoundError,
    compute_venue_metrics,
    create_stored_plan,
    get_stored_plan,
    optimize_seating_plan,
    reoptimize_stored_plan,
    stage_rsvp_changes,
    validate_submitted_seating,
)

router = APIRouter()


@router.get("/health", response_model=HealthResponse, tags=["System"])
def health_check() -> HealthResponse:
    """Return service health, solver dependency version, and active storage backend."""
    settings = get_settings()
    return HealthResponse(
        status="ok",
        app_name=settings.app_name,
        version=settings.app_version,
        ortools_version=ortools.__version__,
        storage_backend=settings.storage_backend,
    )


@router.post(
    "/api/v1/venues/validate",
    response_model=VenueValidateResponse,
    tags=["Venues"],
)
def validate_venue(payload: VenueValidateRequest) -> VenueValidateResponse:
    """Validate venue layout, winter comfort zones, wheelchair slots, and optional guest references."""
    return compute_venue_metrics(payload)


@router.post(
    "/api/v1/seating/optimize",
    response_model=OptimizationResult,
    tags=["Seating"],
)
def optimize_seating(payload: SeatingOptimizeRequest) -> OptimizationResult:
    """Optimize seating assignments with CP-SAT and verify independently."""
    try:
        return optimize_seating_plan(payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post(
    "/api/v1/seating/validate",
    response_model=SeatingValidateResponse,
    tags=["Seating"],
)
def validate_seating(payload: SeatingValidateRequest) -> SeatingValidateResponse:
    """Independently validate any seating plan against hard and soft constraints."""
    try:
        return validate_submitted_seating(payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post(
    "/api/v1/seating/plans",
    response_model=StoredSeatingPlan,
    status_code=201,
    tags=["Plans & RSVP"],
)
def create_plan(payload: CreatePlanRequest) -> StoredSeatingPlan:
    """Create, optimize, validate, and store an initial versioned seating plan."""
    try:
        return create_stored_plan(payload)
    except PlanInfeasibleOrTimeoutError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get(
    "/api/v1/seating/plans/{plan_id}",
    response_model=StoredSeatingPlan,
    tags=["Plans & RSVP"],
)
def get_plan(plan_id: str) -> StoredSeatingPlan:
    """Retrieve a versioned seating plan by plan_id."""
    try:
        return get_stored_plan(plan_id)
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post(
    "/api/v1/seating/plans/{plan_id}/rsvp",
    response_model=RsvpStageResponse,
    tags=["Plans & RSVP"],
)
def submit_rsvp_changes(plan_id: str, payload: RsvpChangeRequest) -> RsvpStageResponse:
    """Validate and stage RSVP additions, cancellations, and preference updates onto a plan."""
    try:
        return stage_rsvp_changes(plan_id, payload)
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post(
    "/api/v1/seating/plans/{plan_id}/reoptimize",
    response_model=ReoptimizationResult,
    tags=["Plans & RSVP"],
)
def reoptimize_plan(plan_id: str, payload: ReoptimizePlanRequest) -> ReoptimizationResult:
    """
    Reoptimize a stored seating plan after RSVP changes with minimal movement
    while preserving the previous plan if reoptimization fails or times out.
    """
    try:
        return reoptimize_stored_plan(plan_id, payload)
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

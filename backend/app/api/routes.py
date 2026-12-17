"""API endpoints for Shaadi Seating Solver."""

from __future__ import annotations

import ortools
from fastapi import APIRouter, HTTPException

from app.core.config import get_settings
from app.models.api_schemas import (
    HealthResponse,
    SeatingOptimizeRequest,
    SeatingValidateRequest,
    SeatingValidateResponse,
    VenueValidateRequest,
    VenueValidateResponse,
)
from app.models.domain import OptimizationResult
from app.services.seating_service import (
    compute_venue_metrics,
    optimize_seating_plan,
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
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc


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
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc

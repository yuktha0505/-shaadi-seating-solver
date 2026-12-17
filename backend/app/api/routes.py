"""API endpoints for Shaadi Seating Solver."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any, Dict, Literal, Union

import ortools
from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse

from app.core.config import get_settings
from app.models.api_schemas import (
    CreatePlanRequest,
    ExportPlanRequest,
    ExportPlanResponse,
    GuestCsvUploadResponse,
    GuestImportRequest,
    GuestImportResponse,
    HealthResponse,
    PresignedDownloadResponse,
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
    export_stored_plan,
    get_export_presigned_url,
    get_stored_plan,
    import_and_validate_guests,
    optimize_seating_plan,
    reoptimize_stored_plan,
    stage_rsvp_changes,
    stream_export_bytes,
    upload_guest_csv_file,
    validate_submitted_seating,
)
from app.storage.base import OptimisticConcurrencyError, StorageServiceError
from app.storage.s3_service import InvalidUploadError, S3ObjectNotFoundError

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


@router.get("/api/v1/demo/sample-event", tags=["System"])
def get_sample_demo_event() -> Dict[str, Any]:
    """Return the sample Jaipur Winter Sangeet dataset for clearly labeled demo loading."""
    candidates = [
        Path(__file__).resolve().parents[3] / "sample_data" / "winter_sangeet_venue.json",
        Path(__file__).resolve().parents[1] / "data" / "winter_sangeet_venue.json",
    ]
    sample_path = next((p for p in candidates if p.exists()), None)
    if sample_path is None:
        raise HTTPException(status_code=404, detail="Sample dataset not found.")
    with sample_path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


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
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except (PlanInfeasibleOrTimeoutError, ValueError) as exc:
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
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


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
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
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
    while preserving the previous plan if reoptimization fails, times out, or conflicts.
    """
    try:
        return reoptimize_stored_plan(plan_id, payload)
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post(
    "/api/v1/guests/upload-csv",
    response_model=GuestCsvUploadResponse,
    tags=["Guests & Exports (S3)"],
)
async def upload_guests_csv(file: UploadFile = File(...)) -> GuestCsvUploadResponse:
    """Validate and upload a guest CSV file to private S3 storage."""
    settings = get_settings()
    max_bytes = settings.max_csv_upload_bytes
    chunks = []
    total_read = 0
    while True:
        chunk = await file.read(65536)
        if not chunk:
            break
        total_read += len(chunk)
        if total_read > max_bytes:
            raise HTTPException(
                status_code=400,
                detail=f"Uploaded CSV exceeds max allowed size ({max_bytes} bytes).",
            )
        chunks.append(chunk)
    data = b"".join(chunks)
    try:
        return upload_guest_csv_file(
            filename=file.filename,
            content_type=file.content_type,
            data=data,
        )
    except InvalidUploadError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post(
    "/api/v1/guests/import",
    response_model=GuestImportResponse,
    tags=["Guests & Exports (S3)"],
)
def import_guests(payload: GuestImportRequest) -> GuestImportResponse:
    """Import and validate guest records from an uploaded S3 key or raw CSV content."""
    try:
        return import_and_validate_guests(payload)
    except S3ObjectNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post(
    "/api/v1/seating/plans/{plan_id}/export",
    response_model=ExportPlanResponse,
    tags=["Guests & Exports (S3)"],
)
def export_plan(plan_id: str, payload: ExportPlanRequest) -> ExportPlanResponse:
    """Export a stored seating plan (CSV or JSON) to private S3 storage with presigned download URL."""
    try:
        return export_stored_plan(plan_id, payload)
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get(
    "/api/v1/seating/plans/{plan_id}/exports/download",
    response_model=None,
    tags=["Guests & Exports (S3)"],
)
def download_plan_export(
    plan_id: str,
    s3_key: str = Query(..., min_length=1),
    mode: Literal["stream", "presigned"] = Query(default="stream"),
) -> Union[PresignedDownloadResponse, StreamingResponse]:
    """Download an exported seating plan safely via presigned URL or streaming response."""
    try:
        if mode == "presigned":
            return get_export_presigned_url(plan_id, s3_key)
        data, media_type, download_name = stream_export_bytes(plan_id, s3_key)
        return StreamingResponse(
            io.BytesIO(data),
            media_type=media_type,
            headers={"Content-Disposition": f'attachment; filename="{download_name}"'},
        )
    except (PlanNotFoundError, S3ObjectNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

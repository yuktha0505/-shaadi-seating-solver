"""API endpoints for Shaadi Seating Solver."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any, Dict, Literal, Optional, Union

import ortools
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse

from app.core.auth import AuthenticatedUser, require_authenticated_actor
from app.core.config import get_settings
from app.models.api_schemas import (
    ColdWaveDecisionRequest,
    ColdWaveProposalResponse,
    ColdWaveProposeRequest,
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
    ColdWaveProposal,
    OptimizationResult,
    ReoptimizationResult,
    RsvpChangeRequest,
    StoredSeatingPlan,
)
from app.services.seating_service import (
    AuthenticationRequiredError,
    PlanInfeasibleOrTimeoutError,
    PlanNotFoundError,
    ProposalNotFoundError,
    approve_cold_wave_proposal,
    compute_venue_metrics,
    create_stored_plan,
    export_stored_plan,
    get_export_presigned_url,
    get_pending_cold_wave_proposal,
    get_stored_plan,
    import_and_validate_guests,
    optimize_seating_plan,
    propose_cold_wave_incident,
    reject_cold_wave_proposal,
    reoptimize_stored_plan,
    stage_rsvp_changes,
    stream_export_bytes,
    upload_guest_csv_file,
    validate_submitted_seating,
)
from app.storage.base import OptimisticConcurrencyError, StorageServiceError
from app.storage.s3_service import InvalidUploadError, S3ObjectNotFoundError

router = APIRouter()
protected_router = APIRouter(dependencies=[Depends(require_authenticated_actor)])


def _actor_sub(actor: Optional[AuthenticatedUser]) -> Optional[str]:
    return actor.sub if actor is not None else None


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


@protected_router.get("/api/v1/demo/sample-event", tags=["System"])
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


@protected_router.post(
    "/api/v1/venues/validate",
    response_model=VenueValidateResponse,
    tags=["Venues"],
)
def validate_venue(payload: VenueValidateRequest) -> VenueValidateResponse:
    """Validate venue layout, winter comfort zones, wheelchair slots, and optional guest references."""
    return compute_venue_metrics(payload)


@protected_router.post(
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


@protected_router.post(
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


@protected_router.post(
    "/api/v1/seating/plans",
    response_model=StoredSeatingPlan,
    status_code=201,
    tags=["Plans & RSVP"],
)
def create_plan(
    payload: CreatePlanRequest,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> StoredSeatingPlan:
    """Create, optimize, validate, and store an initial versioned seating plan."""
    try:
        return create_stored_plan(payload, owner_id=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except (PlanInfeasibleOrTimeoutError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@protected_router.get(
    "/api/v1/seating/plans/{plan_id}",
    response_model=StoredSeatingPlan,
    tags=["Plans & RSVP"],
)
def get_plan(
    plan_id: str,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> StoredSeatingPlan:
    """Retrieve a versioned seating plan by plan_id."""
    try:
        return get_stored_plan(plan_id, actor_sub=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@protected_router.post(
    "/api/v1/seating/plans/{plan_id}/rsvp",
    response_model=RsvpStageResponse,
    tags=["Plans & RSVP"],
)
def submit_rsvp_changes(
    plan_id: str,
    payload: RsvpChangeRequest,
    expected_revision: Optional[int] = Query(default=None, ge=1),
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> RsvpStageResponse:
    """Validate and stage RSVP additions, cancellations, and preference updates onto a plan."""
    try:
        return stage_rsvp_changes(
            plan_id,
            payload,
            expected_revision=expected_revision,
            actor_sub=_actor_sub(actor),
        )
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@protected_router.post(
    "/api/v1/seating/plans/{plan_id}/reoptimize",
    response_model=ReoptimizationResult,
    tags=["Plans & RSVP"],
)
def reoptimize_plan(
    plan_id: str,
    payload: ReoptimizePlanRequest,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> ReoptimizationResult:
    """
    Reoptimize a stored seating plan after RSVP changes with minimal movement
    while preserving the previous plan if reoptimization fails, times out, or conflicts.
    """
    try:
        return reoptimize_stored_plan(plan_id, payload, actor_sub=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@protected_router.post(
    "/api/v1/seating/plans/{plan_id}/cold-wave/propose",
    response_model=ColdWaveProposalResponse,
    tags=["Cold Wave"],
)
def propose_cold_wave(
    plan_id: str,
    payload: ColdWaveProposeRequest,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> ColdWaveProposalResponse:
    """Generate and persist a pending Cold Wave incident proposal without mutating active seating."""
    try:
        return propose_cold_wave_incident(plan_id, payload, actor_sub=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@protected_router.get(
    "/api/v1/seating/plans/{plan_id}/cold-wave/proposal",
    response_model=ColdWaveProposal,
    tags=["Cold Wave"],
)
def get_cold_wave_proposal(
    plan_id: str,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> ColdWaveProposal:
    """Retrieve the active pending Cold Wave proposal for a plan."""
    try:
        return get_pending_cold_wave_proposal(plan_id, actor_sub=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except (PlanNotFoundError, ProposalNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@protected_router.post(
    "/api/v1/seating/plans/{plan_id}/cold-wave/approve",
    response_model=StoredSeatingPlan,
    tags=["Cold Wave"],
)
def approve_cold_wave(
    plan_id: str,
    payload: ColdWaveDecisionRequest,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> StoredSeatingPlan:
    """Atomically validate and apply the pending Cold Wave proposal."""
    try:
        return approve_cold_wave_proposal(plan_id, payload, actor_sub=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except (PlanNotFoundError, ProposalNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@protected_router.post(
    "/api/v1/seating/plans/{plan_id}/cold-wave/reject",
    response_model=StoredSeatingPlan,
    tags=["Cold Wave"],
)
def reject_cold_wave(
    plan_id: str,
    payload: ColdWaveDecisionRequest,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> StoredSeatingPlan:
    """Atomically reject and clear the pending Cold Wave proposal without altering seating."""
    try:
        return reject_cold_wave_proposal(plan_id, payload, actor_sub=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except (PlanNotFoundError, ProposalNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except OptimisticConcurrencyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@protected_router.post(
    "/api/v1/guests/upload-csv",
    response_model=GuestCsvUploadResponse,
    tags=["Guests & Exports (S3)"],
)
async def upload_guests_csv(
    file: UploadFile = File(...),
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> GuestCsvUploadResponse:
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
            owner_sub=_actor_sub(actor),
        )
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except InvalidUploadError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@protected_router.post(
    "/api/v1/guests/import",
    response_model=GuestImportResponse,
    tags=["Guests & Exports (S3)"],
)
def import_guests(
    payload: GuestImportRequest,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> GuestImportResponse:
    """Import and validate guest records from an uploaded S3 key or raw CSV content."""
    try:
        return import_and_validate_guests(payload, actor_sub=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except S3ObjectNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@protected_router.post(
    "/api/v1/seating/plans/{plan_id}/export",
    response_model=ExportPlanResponse,
    tags=["Guests & Exports (S3)"],
)
def export_plan(
    plan_id: str,
    payload: ExportPlanRequest,
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> ExportPlanResponse:
    """Export a stored seating plan (CSV or JSON) to private S3 storage with presigned download URL."""
    try:
        return export_stored_plan(plan_id, payload, actor_sub=_actor_sub(actor))
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except PlanNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@protected_router.get(
    "/api/v1/seating/plans/{plan_id}/exports/download",
    response_model=None,
    tags=["Guests & Exports (S3)"],
)
def download_plan_export(
    plan_id: str,
    s3_key: str = Query(..., min_length=1),
    mode: Literal["stream", "presigned"] = Query(default="stream"),
    actor: Optional[AuthenticatedUser] = Depends(require_authenticated_actor),
) -> Union[PresignedDownloadResponse, StreamingResponse]:
    """Download an exported seating plan safely via presigned URL or streaming response."""
    try:
        actor_sub = _actor_sub(actor)
        if mode == "presigned":
            return get_export_presigned_url(plan_id, s3_key, actor_sub=actor_sub)
        data, media_type, download_name = stream_export_bytes(
            plan_id,
            s3_key,
            actor_sub=actor_sub,
        )
        return StreamingResponse(
            io.BytesIO(data),
            media_type=media_type,
            headers={"Content-Disposition": f'attachment; filename="{download_name}"'},
        )
    except AuthenticationRequiredError as exc:
        raise HTTPException(
            status_code=401,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except (PlanNotFoundError, S3ObjectNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except StorageServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


router.include_router(protected_router)

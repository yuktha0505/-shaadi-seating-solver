"""Service orchestration for venue validation, seating optimization, and RSVP delta reoptimization."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Dict, List, Optional
from uuid import uuid4

from app.core.config import get_settings
from app.core.weights import DEFAULT_WEIGHTS, ObjectiveWeights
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
    PresignedDownloadResponse,
    ReoptimizePlanRequest,
    RsvpStageResponse,
    SeatingOptimizeRequest,
    SeatingValidateRequest,
    SeatingValidateResponse,
    VenueMetrics,
    VenueValidateRequest,
    VenueValidateResponse,
)
from app.models.domain import (
    ColdWaveOptimizationResult,
    ColdWaveProposal,
    ComfortRequirement,
    Guest,
    OptimizationResult,
    ReoptimizationResult,
    RsvpChangeRequest,
    StoredSeatingPlan,
    ValidationStatus,
    Venue,
    ZoneType,
    apply_rsvp_changes,
    validate_cross_references,
)
from app.optimizer.cpsat_solver import (
    reoptimize_seating,
    run_preflight_checks,
    solve_cold_wave_incident,
    solve_seating,
)
from app.services.csv_guests import (
    export_plan_to_csv,
    export_plan_to_json,
    parse_guests_from_csv,
)
from app.services.movement import build_movement_report
from app.services.validator import (
    build_seating_plan_from_map,
    collect_unprotected_guests,
    validate_cold_wave_plan,
    validate_reoptimization_invariants,
    validate_seating_plan,
)
from app.storage.base import (
    OptimisticConcurrencyError,
    SeatingPlanStore,
    StorageServiceError,
    get_plan_store,
)
from app.storage.s3_service import (
    InvalidUploadError,
    S3ObjectNotFoundError,
    S3StorageService,
    get_s3_service,
)


class PlanNotFoundError(LookupError):
    """Raised when a requested plan_id does not exist in storage."""


class ProposalNotFoundError(LookupError):
    """Raised when no matching pending Cold Wave proposal exists for a plan."""


class PlanInfeasibleOrTimeoutError(ValueError):
    """Raised when initial plan creation cannot produce a valid seating plan."""

    def __init__(self, status: ValidationStatus, diagnostics: List[str]) -> None:
        self.validation_status = status
        self.diagnostics = diagnostics
        super().__init__(f"{status.value}: {' | '.join(diagnostics)}")


class AuthenticationRequiredError(PermissionError):
    """Raised when authentication is active but a service operation lacks a caller identity."""


def _resolve_actor_context(actor_sub: Optional[str]) -> tuple[bool, Optional[str]]:
    """
    Validate authentication configuration and normalize caller subject.
    When auth is active (production, DynamoDB, or explicit AUTH_ENABLED=true),
    a non-empty caller identity is mandatory even for direct service calls.
    """
    settings = get_settings()
    settings.validate_auth_configuration()
    auth_active = settings.is_auth_active
    cleaned = actor_sub.strip() if actor_sub is not None else None
    if cleaned == "":
        raise AuthenticationRequiredError("Caller identity must not be blank.")
    if auth_active and cleaned is None:
        raise AuthenticationRequiredError(
            "Authenticated user identity is required when authentication is active."
        )
    return auth_active, cleaned


def compute_venue_metrics(req: VenueValidateRequest) -> VenueValidateResponse:
    """Validate venue geometry, accessibility slots, and optional guest cross-references."""
    venue = req.venue
    default_wc = venue.default_max_wheelchairs_per_accessible_table

    total_capacity = sum(t.capacity for t in venue.tables)
    accessible_tables = [t for t in venue.tables if t.wheelchair_accessible]
    accessible_slots = sum(t.effective_max_wheelchairs(default_wc) for t in accessible_tables)
    warm_seats = sum(t.capacity for t in venue.tables if t.is_warm_sheltered())
    cold_seats = sum(
        t.capacity for t in venue.tables if t.draught_exposed or t.zone == ZoneType.COLD_DRAUGHT
    )
    vip_seats = sum(t.capacity for t in venue.tables if t.zone == ZoneType.VIP_STAGE)

    warnings: List[str] = []
    errors: List[str] = []

    if warm_seats == 0:
        warnings.append("Venue has 0 warm/sheltered seats for elderly guests.")
    if accessible_slots == 0:
        warnings.append("Venue has 0 wheelchair-accessible slots.")

    if req.guests is not None:
        try:
            guest_map, table_map, incompat_pairs = validate_cross_references(venue, req.guests)
            preflight = run_preflight_checks(venue, req.guests, guest_map, table_map, incompat_pairs)
            errors.extend(preflight)
            elderly_count = sum(1 for g in req.guests if g.elderly)
            if elderly_count > warm_seats:
                warnings.append(
                    f"Elderly guests ({elderly_count}) exceed warm/sheltered seats ({warm_seats}); some may use neutral tables."
                )
        except ValueError as exc:
            errors.append(str(exc))

    metrics = VenueMetrics(
        venue_id=venue.venue_id,
        table_count=len(venue.tables),
        total_capacity=total_capacity,
        accessible_table_count=len(accessible_tables),
        accessible_wheelchair_slots=accessible_slots,
        warm_sheltered_seats=warm_seats,
        cold_draught_seats=cold_seats,
        vip_stage_seats=vip_seats,
    )

    return VenueValidateResponse(
        valid=len(errors) == 0,
        metrics=metrics,
        warnings=warnings,
        errors=errors,
    )


def optimize_seating_plan(req: SeatingOptimizeRequest) -> OptimizationResult:
    """Validate inputs, run CP-SAT optimization, and independently verify the returned plan."""
    settings = get_settings()
    time_limit = req.time_limit_seconds or settings.default_solver_timeout_seconds
    num_workers = req.num_workers or settings.default_solver_workers

    guest_map, table_map, incompat_pairs = validate_cross_references(req.venue, req.guests)

    solver_out = solve_seating(
        venue=req.venue,
        guests=req.guests,
        guest_map=guest_map,
        table_map=table_map,
        incompat_pairs=incompat_pairs,
        time_limit_seconds=time_limit,
        num_workers=num_workers,
        weights=DEFAULT_WEIGHTS,
    )

    if solver_out.assignment_map is None:
        v_status = (
            ValidationStatus.INFEASIBLE
            if solver_out.solver_status == "INFEASIBLE"
            else ValidationStatus.SOLVER_TIMEOUT_OR_UNKNOWN
        )
        return OptimizationResult(
            venue_id=req.venue.venue_id,
            solver_status=solver_out.solver_status,
            validation_status=v_status,
            objective_value=None,
            solve_duration_ms=solver_out.solve_duration_ms,
            plan=None,
            validation_report=None,
            preference_violations=[],
            diagnostics=solver_out.diagnostics,
        )

    report = validate_seating_plan(
        venue=req.venue,
        guests=req.guests,
        guest_table_map=solver_out.assignment_map,
        weights=DEFAULT_WEIGHTS,
    )
    plan = build_seating_plan_from_map(
        venue=req.venue,
        guest_map=guest_map,
        table_map=table_map,
        assignment_map=solver_out.assignment_map,
    )

    return OptimizationResult(
        venue_id=req.venue.venue_id,
        solver_status=solver_out.solver_status,
        validation_status=report.status,
        objective_value=solver_out.objective_value,
        solve_duration_ms=solver_out.solve_duration_ms,
        plan=plan,
        validation_report=report,
        preference_violations=report.preference_violations,
        diagnostics=solver_out.diagnostics,
    )


def validate_submitted_seating(req: SeatingValidateRequest) -> SeatingValidateResponse:
    """Validate an externally supplied seating plan using the independent validator."""
    assignment_map: Dict[str, str]
    if req.guest_table_map is not None:
        assignment_map = dict(req.guest_table_map)
    elif req.assignments is not None:
        assignment_map = {}
        seen_ids = set()
        for item in req.assignments:
            if item.guest_id in seen_ids:
                raise ValueError(f"Duplicate guest_id '{item.guest_id}' in submitted assignments.")
            seen_ids.add(item.guest_id)
            assignment_map[item.guest_id] = item.table_id
    else:
        raise ValueError("Provide either 'assignments' or 'guest_table_map' to validate.")

    report = validate_seating_plan(
        venue=req.venue,
        guests=req.guests,
        guest_table_map=assignment_map,
        weights=DEFAULT_WEIGHTS,
    )
    return SeatingValidateResponse(
        venue_id=req.venue.venue_id,
        validation_report=report,
    )


def create_stored_plan(
    req: CreatePlanRequest,
    store: Optional[SeatingPlanStore] = None,
    owner_id: Optional[str] = None,
) -> StoredSeatingPlan:
    """Create, optimize, independently validate, and store an initial versioned seating plan."""
    auth_active, cleaned_owner = _resolve_actor_context(owner_id)
    active_store = store or get_plan_store()

    if auth_active:
        if req.plan_id is not None:
            raise ValueError(
                "Client-supplied plan_id is not permitted when authentication is active."
            )
        plan_id = f"plan-{uuid4().hex}"
    else:
        plan_id = (req.plan_id.strip() if req.plan_id else "") or f"plan-{uuid4().hex[:12]}"
        if active_store.get_plan(plan_id) is not None:
            raise OptimisticConcurrencyError(f"Plan '{plan_id}' already exists.")

    opt_res = optimize_seating_plan(
        SeatingOptimizeRequest(
            venue=req.venue,
            guests=req.guests,
            time_limit_seconds=req.time_limit_seconds,
            num_workers=req.num_workers,
        )
    )
    if opt_res.plan is None or opt_res.validation_report is None or not opt_res.validation_report.is_hard_valid:
        raise PlanInfeasibleOrTimeoutError(opt_res.validation_status, opt_res.diagnostics)

    now = datetime.now(timezone.utc)
    stored = StoredSeatingPlan(
        plan_id=plan_id,
        owner_id=cleaned_owner,
        version=1,
        revision=1,
        venue=req.venue.model_copy(deep=True),
        active_guests=[g.model_copy(deep=True) for g in req.guests],
        assignments=opt_res.plan.assignments,
        table_summaries=opt_res.plan.table_summaries,
        validation_report=opt_res.validation_report,
        pending_rsvp_changes=None,
        pending_cold_wave_proposal=None,
        created_at=now,
        updated_at=now,
    )
    active_store.save_plan(stored)
    return stored


def get_stored_plan(
    plan_id: str,
    store: Optional[SeatingPlanStore] = None,
    actor_sub: Optional[str] = None,
) -> StoredSeatingPlan:
    """
    Retrieve a versioned seating plan by ID after enforcing ownership.
    Nonexistent, foreign-owned, and legacy unowned plans raise identical PlanNotFoundError
    when an authenticated caller is required or supplied.
    """
    auth_active, cleaned_actor = _resolve_actor_context(actor_sub)
    active_store = store or get_plan_store()
    found = active_store.get_plan(plan_id)
    if found is None:
        raise PlanNotFoundError(f"Plan '{plan_id}' not found.")
    if auth_active or cleaned_actor is not None:
        if found.owner_id is None or found.owner_id != cleaned_actor:
            raise PlanNotFoundError(f"Plan '{plan_id}' not found.")
    return found


def stage_rsvp_changes(
    plan_id: str,
    changes: RsvpChangeRequest,
    expected_revision: Optional[int] = None,
    store: Optional[SeatingPlanStore] = None,
    actor_sub: Optional[str] = None,
) -> RsvpStageResponse:
    """
    Validate RSVP changes against the stored plan and stage them without
    mutating the active valid assignments until reoptimization succeeds.
    Rejects with OptimisticConcurrencyError (409) when a Cold Wave proposal is pending
    or expected_revision does not match the current revision.
    """
    active_store = store or get_plan_store()
    current = get_stored_plan(plan_id, active_store, actor_sub=actor_sub)

    if current.pending_cold_wave_proposal is not None:
        raise OptimisticConcurrencyError(
            f"Plan '{plan_id}' has pending Cold Wave proposal '{current.pending_cold_wave_proposal.proposal_id}'. "
            "Approve or reject the proposal before staging RSVP changes."
        )
    if expected_revision is not None and current.revision != expected_revision:
        raise OptimisticConcurrencyError(
            f"Stale revision on plan '{plan_id}': expected revision {expected_revision}, found {current.revision}."
        )

    next_guests, added_ids, cancelled_ids, updated_ids = apply_rsvp_changes(
        current.venue,
        current.active_guests,
        changes,
    )

    updated_snapshot = current.model_copy(
        deep=True,
        update={
            "revision": current.revision + 1,
            "pending_rsvp_changes": changes.model_copy(deep=True),
            "updated_at": datetime.now(timezone.utc),
        },
    )
    active_store.save_plan(
        updated_snapshot,
        expected_version=current.version,
        expected_revision=current.revision,
        require_no_pending_proposal=True,
    )

    return RsvpStageResponse(
        plan_id=plan_id,
        current_version=current.version,
        current_revision=updated_snapshot.revision,
        staged_changes=changes,
        projected_active_guests=len(next_guests),
        added_count=len(added_ids),
        cancelled_count=len(cancelled_ids),
        updated_count=len(updated_ids),
    )


def reoptimize_stored_plan(
    plan_id: str,
    req: ReoptimizePlanRequest,
    store: Optional[SeatingPlanStore] = None,
    actor_sub: Optional[str] = None,
) -> ReoptimizationResult:
    """
    Apply staged or inline RSVP deltas and run minimal-perturbation reoptimization.
    Preserves the previous valid plan untouched if reoptimization fails or times out,
    and blocks execution with OptimisticConcurrencyError while a Cold Wave proposal is pending.
    """
    active_store = store or get_plan_store()
    current = get_stored_plan(plan_id, active_store, actor_sub=actor_sub)

    if current.pending_cold_wave_proposal is not None:
        raise OptimisticConcurrencyError(
            f"Plan '{plan_id}' has pending Cold Wave proposal '{current.pending_cold_wave_proposal.proposal_id}'. "
            "Approve or reject the proposal before RSVP reoptimization."
        )
    if req.expected_revision is not None and current.revision != req.expected_revision:
        raise OptimisticConcurrencyError(
            f"Stale revision on plan '{plan_id}': expected revision {req.expected_revision}, found {current.revision}."
        )

    changes = (
        req.rsvp_changes
        if req.rsvp_changes is not None
        else (current.pending_rsvp_changes or RsvpChangeRequest())
    )

    next_guests, added_ids, cancelled_ids, updated_ids = apply_rsvp_changes(
        current.venue,
        current.active_guests,
        changes,
    )

    settings = get_settings()
    time_limit = req.time_limit_seconds or settings.default_solver_timeout_seconds
    num_workers = req.num_workers or settings.default_solver_workers

    prev_map: Dict[str, str] = {a.guest_id: a.table_id for a in current.assignments}
    guest_map, table_map, incompat_pairs = validate_cross_references(current.venue, next_guests)

    solver_out = reoptimize_seating(
        venue=current.venue,
        guests=next_guests,
        guest_map=guest_map,
        table_map=table_map,
        incompat_pairs=incompat_pairs,
        previous_assignments=prev_map,
        updated_guest_ids=updated_ids,
        minimize_movement=req.minimize_movement,
        time_limit_seconds=time_limit,
        num_workers=num_workers,
        weights=DEFAULT_WEIGHTS,
    )

    if solver_out.assignment_map is None:
        v_status = (
            ValidationStatus.INFEASIBLE
            if solver_out.solver_status == "INFEASIBLE"
            else ValidationStatus.SOLVER_TIMEOUT_OR_UNKNOWN
        )
        return ReoptimizationResult(
            plan_id=plan_id,
            previous_version=current.version,
            new_version=current.version,
            solver_status=solver_out.solver_status,
            validation_status=v_status,
            objective_value=None,
            solve_duration_ms=solver_out.solve_duration_ms,
            plan=None,
            movement_report=None,
            validation_report=None,
            preference_violations=[],
            diagnostics=solver_out.diagnostics,
            previous_plan_preserved=True,
        )

    movement_report = build_movement_report(
        venue=current.venue,
        previous_guests=current.active_guests,
        new_guests=next_guests,
        previous_assignments=prev_map,
        new_assignments=solver_out.assignment_map,
        added_ids=added_ids,
        cancelled_ids=cancelled_ids,
        updated_ids=updated_ids,
        incompat_pairs=incompat_pairs,
    )

    validation_report = validate_reoptimization_invariants(
        venue=current.venue,
        previous_guests=current.active_guests,
        new_guests=next_guests,
        previous_assignments=prev_map,
        new_assignments=solver_out.assignment_map,
        added_ids=added_ids,
        cancelled_ids=cancelled_ids,
        movement_report=movement_report,
        weights=DEFAULT_WEIGHTS,
    )

    if not validation_report.is_hard_valid:
        return ReoptimizationResult(
            plan_id=plan_id,
            previous_version=current.version,
            new_version=current.version,
            solver_status=solver_out.solver_status,
            validation_status=validation_report.status,
            objective_value=None,
            solve_duration_ms=solver_out.solve_duration_ms,
            plan=None,
            movement_report=movement_report,
            validation_report=validation_report,
            preference_violations=validation_report.preference_violations,
            diagnostics=solver_out.diagnostics + [
                "Independent validator rejected reoptimized plan; previous valid plan preserved."
            ],
            previous_plan_preserved=True,
        )

    new_seating_plan = build_seating_plan_from_map(
        venue=current.venue,
        guest_map=guest_map,
        table_map=table_map,
        assignment_map=solver_out.assignment_map,
    )
    new_version = current.version + 1
    now = datetime.now(timezone.utc)
    stored_next = StoredSeatingPlan(
        plan_id=plan_id,
        owner_id=current.owner_id,
        version=new_version,
        revision=current.revision + 1,
        venue=current.venue.model_copy(deep=True),
        active_guests=next_guests,
        assignments=new_seating_plan.assignments,
        table_summaries=new_seating_plan.table_summaries,
        validation_report=validation_report,
        pending_rsvp_changes=None,
        pending_cold_wave_proposal=None,
        created_at=current.created_at,
        updated_at=now,
    )
    active_store.save_plan(
        stored_next,
        expected_version=current.version,
        expected_revision=current.revision,
        require_no_pending_proposal=True,
    )

    return ReoptimizationResult(
        plan_id=plan_id,
        previous_version=current.version,
        new_version=new_version,
        solver_status=solver_out.solver_status,
        validation_status=validation_report.status,
        objective_value=solver_out.objective_value,
        solve_duration_ms=solver_out.solve_duration_ms,
        plan=stored_next,
        movement_report=movement_report,
        validation_report=validation_report,
        preference_violations=validation_report.preference_violations,
        diagnostics=solver_out.diagnostics,
        previous_plan_preserved=True,
    )


def upload_guest_csv_file(
    filename: Optional[str],
    content_type: Optional[str],
    data: bytes,
    s3_service: Optional[S3StorageService] = None,
    owner_sub: Optional[str] = None,
) -> GuestCsvUploadResponse:
    """Validate uploaded CSV bytes, parse guest models, and persist privately to S3."""
    _, cleaned_owner = _resolve_actor_context(owner_sub)
    svc = s3_service or get_s3_service()
    svc.validate_csv_upload(filename, content_type, data)
    guests, warnings = parse_guests_from_csv(data)
    s3_key = svc.upload_guest_csv(
        filename=filename,
        content_type=content_type,
        data=data,
        owner_sub=cleaned_owner,
    )
    return GuestCsvUploadResponse(
        s3_bucket=svc.bucket_name,
        s3_key=s3_key,
        row_count=len(guests),
        guests=guests,
        warnings=warnings,
    )


def verify_guest_upload_key_scope(
    s3_key: str,
    actor_sub: Optional[str],
    s3_service: Optional[S3StorageService] = None,
) -> None:
    """Validate guest CSV S3 import key syntax and owner prefix isolation."""
    auth_active, cleaned_actor = _resolve_actor_context(actor_sub)
    cleaned_key = (s3_key or "").strip()
    if (
        not cleaned_key
        or cleaned_key != s3_key
        or ".." in cleaned_key
        or "\\" in cleaned_key
        or "?" in cleaned_key
        or "#" in cleaned_key
        or "//" in cleaned_key
        or any(ch.isspace() for ch in cleaned_key)
        or not cleaned_key.startswith("uploads/guests/")
        or not cleaned_key.lower().endswith(".csv")
    ):
        raise ValueError("Invalid s3_key prefix or path; expected 'uploads/guests/....csv'.")

    rel_path = cleaned_key[len("uploads/guests/"):]
    parts = rel_path.split("/")
    if not rel_path or any(not p for p in parts):
        raise ValueError("Malformed guest upload s3_key path.")

    if auth_active or cleaned_actor is not None:
        svc = s3_service or get_s3_service()
        safe_owner = svc.sanitize_owner_sub(cleaned_actor or "")
        if len(parts) > 2:
            raise ValueError("Malformed guest upload s3_key path.")
        if len(parts) != 2 or parts[0] != safe_owner:
            raise PermissionError(
                f"Guest upload key '{cleaned_key}' is not authorized for caller."
            )
    elif len(parts) > 2:
        raise ValueError("Malformed guest upload s3_key path.")


def import_and_validate_guests(
    req: GuestImportRequest,
    s3_service: Optional[S3StorageService] = None,
    actor_sub: Optional[str] = None,
) -> GuestImportResponse:
    """Import guest CSV either from S3 (uploads/guests/...) or raw text and validate records."""
    if bool(req.s3_key) == bool(req.csv_content):
        raise ValueError("Provide exactly one of 's3_key' or 'csv_content'.")

    if req.s3_key is not None:
        svc = s3_service or get_s3_service()
        verify_guest_upload_key_scope(req.s3_key, actor_sub=actor_sub, s3_service=svc)
        raw_bytes = svc.get_object_bytes(req.s3_key)
    else:
        raw_bytes = (req.csv_content or "").encode("utf-8")

    guests, warnings = parse_guests_from_csv(raw_bytes)
    errors: List[str] = []

    if req.venue is not None:
        venue_check = compute_venue_metrics(
            VenueValidateRequest(venue=req.venue, guests=guests)
        )
        warnings.extend(venue_check.warnings)
        errors.extend(venue_check.errors)

    return GuestImportResponse(
        valid=len(errors) == 0,
        guest_count=len(guests),
        guests=guests,
        warnings=warnings,
        errors=errors,
    )


def export_stored_plan(
    plan_id: str,
    req: ExportPlanRequest,
    store: Optional[SeatingPlanStore] = None,
    s3_service: Optional[S3StorageService] = None,
    actor_sub: Optional[str] = None,
) -> ExportPlanResponse:
    """Serialize a stored seating plan to CSV or JSON and upload privately to S3."""
    plan = get_stored_plan(plan_id, store=store, actor_sub=actor_sub)
    svc = s3_service or get_s3_service()

    if req.format == "csv":
        payload = export_plan_to_csv(plan)
    else:
        payload = export_plan_to_json(plan)

    s3_key = svc.upload_plan_export(
        plan_id=plan.plan_id,
        version=plan.version,
        fmt=req.format,
        data=payload,
        revision=plan.revision,
        owner_sub=plan.owner_id,
    )
    presigned_url = (
        svc.generate_presigned_download_url(s3_key, plan_id=plan.plan_id)
        if req.include_presigned_url
        else None
    )
    return ExportPlanResponse(
        plan_id=plan.plan_id,
        version=plan.version,
        revision=plan.revision,
        format=req.format,
        s3_bucket=svc.bucket_name,
        s3_key=s3_key,
        byte_size=len(payload),
        presigned_url=presigned_url,
        expires_in_seconds=svc.presigned_expiry_seconds if req.include_presigned_url else None,
    )


def verify_export_key_scope(
    plan_id: str,
    s3_key: str,
    s3_service: Optional[S3StorageService] = None,
    owner_sub: Optional[str] = None,
) -> None:
    """Ensure s3_key strictly belongs to the verified owner and collision-resistant plan prefix."""
    auth_active, cleaned_owner = _resolve_actor_context(owner_sub)
    cleaned_key = (s3_key or "").strip()
    if (
        not cleaned_key
        or cleaned_key != s3_key
        or ".." in cleaned_key
        or "\\" in cleaned_key
        or "?" in cleaned_key
        or "#" in cleaned_key
        or "//" in cleaned_key
        or any(ch.isspace() for ch in cleaned_key)
        or not cleaned_key.lower().endswith((".csv", ".json"))
    ):
        raise ValueError(f"Export key '{s3_key}' is not authorized for plan '{plan_id}'.")

    svc = s3_service or get_s3_service()
    safe_plan = svc.sanitize_plan_segment(plan_id)
    if auth_active or cleaned_owner is not None:
        safe_owner = svc.sanitize_owner_sub(cleaned_owner or "")
        expected_prefix = f"exports/{safe_owner}/{safe_plan}/"
    else:
        expected_prefix = f"exports/{safe_plan}/"

    if not cleaned_key.startswith(expected_prefix):
        raise ValueError(f"Export key '{s3_key}' is not authorized for plan '{plan_id}'.")


def get_export_presigned_url(
    plan_id: str,
    s3_key: str,
    store: Optional[SeatingPlanStore] = None,
    s3_service: Optional[S3StorageService] = None,
    actor_sub: Optional[str] = None,
) -> PresignedDownloadResponse:
    """Return a short-lived presigned download URL for a scoped plan export."""
    plan = get_stored_plan(plan_id, store=store, actor_sub=actor_sub)
    svc = s3_service or get_s3_service()
    verify_export_key_scope(plan_id, s3_key, svc, owner_sub=plan.owner_id)
    # Verify object exists before signing
    svc.get_object_bytes(s3_key)
    url = svc.generate_presigned_download_url(s3_key, plan_id=plan.plan_id)
    return PresignedDownloadResponse(
        plan_id=plan_id,
        s3_key=s3_key,
        presigned_url=url,
        expires_in_seconds=svc.presigned_expiry_seconds,
    )


def stream_export_bytes(
    plan_id: str,
    s3_key: str,
    store: Optional[SeatingPlanStore] = None,
    s3_service: Optional[S3StorageService] = None,
    actor_sub: Optional[str] = None,
) -> tuple[bytes, str, str]:
    """Fetch private export bytes from S3 after verifying plan existence and key scope."""
    plan = get_stored_plan(plan_id, store=store, actor_sub=actor_sub)
    svc = s3_service or get_s3_service()
    verify_export_key_scope(plan_id, s3_key, svc, owner_sub=plan.owner_id)
    data = svc.get_object_bytes(s3_key)
    safe_name = svc.sanitize_plan_segment(plan_id)
    if s3_key.endswith(".json"):
        return data, "application/json; charset=utf-8", f"{safe_name}_seating.json"
    return data, "text/csv; charset=utf-8", f"{safe_name}_seating.csv"


def run_cold_wave_incident_optimization(
    venue: Venue,
    guests: List[Guest],
    previous_assignments: Optional[Dict[str, str]] = None,
    allow_pin_override: bool = True,
    updated_guest_ids: Optional[Set[str]] = None,
    time_limit_seconds: Optional[float] = None,
    num_workers: Optional[int] = None,
    weights: ObjectiveWeights = DEFAULT_WEIGHTS,
) -> ColdWaveOptimizationResult:
    """
    Stateless Cold Wave Phase 2 orchestration: solves the 4-stage lexicographic incident
    problem without mutating any active plan, then runs independent validation.
    """
    settings = get_settings()
    t_limit = time_limit_seconds or settings.default_solver_timeout_seconds
    workers = num_workers or settings.default_solver_workers

    venue_copy = venue.model_copy(deep=True)
    guests_copy = [g.model_copy(deep=True) for g in guests]
    prev_copy = dict(previous_assignments) if previous_assignments is not None else None
    updated_copy = set(updated_guest_ids) if updated_guest_ids is not None else None
    guest_map, table_map, incompat_pairs = validate_cross_references(
        venue_copy,
        guests_copy,
        allow_incident_pin_override=True,
    )

    solver_out = solve_cold_wave_incident(
        venue=venue_copy,
        guests=guests_copy,
        guest_map=guest_map,
        table_map=table_map,
        incompat_pairs=incompat_pairs,
        previous_assignments=prev_copy,
        updated_guest_ids=updated_copy,
        allow_pin_override=allow_pin_override,
        time_limit_seconds=t_limit,
        num_workers=workers,
        weights=weights,
    )

    if solver_out.assignment_map is None:
        v_status = (
            ValidationStatus.INFEASIBLE
            if solver_out.solver_status == "INFEASIBLE"
            else ValidationStatus.SOLVER_TIMEOUT_OR_UNKNOWN
        )
        return ColdWaveOptimizationResult(
            venue_id=venue_copy.venue_id,
            solver_status=solver_out.solver_status,
            validation_status=v_status,
            is_optimal_proven=False,
            stage_statuses=solver_out.stage_statuses,
            unprotected_count=None,
            requires_warm_unprotected_count=None,
            cold_sensitive_unprotected_count=None,
            pin_override_count=None,
            weighted_movement_cost=None,
            comfort_objective_value=None,
            solve_duration_ms=solver_out.solve_duration_ms,
            plan=None,
            unprotected_guests=[],
            overridden_pins=[],
            validation_report=None,
            diagnostics=solver_out.diagnostics,
        )

    report = validate_cold_wave_plan(
        venue=venue_copy,
        guests=guests_copy,
        guest_table_map=solver_out.assignment_map,
        overridden_pins=solver_out.overridden_pins,
        allow_pin_override=allow_pin_override,
        weights=weights,
    )
    if not report.is_hard_valid:
        return ColdWaveOptimizationResult(
            venue_id=venue_copy.venue_id,
            solver_status=solver_out.solver_status,
            validation_status=report.status,
            is_optimal_proven=False,
            stage_statuses=solver_out.stage_statuses,
            unprotected_count=solver_out.unprotected_count,
            requires_warm_unprotected_count=solver_out.requires_warm_unprotected_count,
            cold_sensitive_unprotected_count=solver_out.cold_sensitive_unprotected_count,
            pin_override_count=solver_out.pin_override_count,
            weighted_movement_cost=solver_out.weighted_movement_cost,
            comfort_objective_value=solver_out.comfort_objective_value,
            solve_duration_ms=solver_out.solve_duration_ms,
            plan=None,
            unprotected_guests=[],
            overridden_pins=solver_out.overridden_pins,
            validation_report=report,
            diagnostics=solver_out.diagnostics
            + ["Independent Cold Wave validator rejected solver witness."],
        )

    seating_plan = build_seating_plan_from_map(
        venue=venue_copy,
        guest_map=guest_map,
        table_map=table_map,
        assignment_map=solver_out.assignment_map,
    )
    unprotected_records = collect_unprotected_guests(
        venue_copy, guests_copy, solver_out.assignment_map
    )

    return ColdWaveOptimizationResult(
        venue_id=venue_copy.venue_id,
        solver_status=solver_out.solver_status,
        validation_status=report.status,
        is_optimal_proven=solver_out.is_optimal_proven,
        stage_statuses=solver_out.stage_statuses,
        unprotected_count=len(unprotected_records),
        requires_warm_unprotected_count=sum(
            1
            for r in unprotected_records
            if r.comfort_requirement == ComfortRequirement.REQUIRES_WARM
        ),
        cold_sensitive_unprotected_count=sum(
            1
            for r in unprotected_records
            if r.comfort_requirement == ComfortRequirement.COLD_SENSITIVE
        ),
        pin_override_count=len(solver_out.overridden_pins),
        weighted_movement_cost=solver_out.weighted_movement_cost,
        comfort_objective_value=solver_out.comfort_objective_value,
        solve_duration_ms=solver_out.solve_duration_ms,
        plan=seating_plan,
        unprotected_guests=unprotected_records,
        overridden_pins=solver_out.overridden_pins,
        validation_report=report,
        diagnostics=solver_out.diagnostics,
    )


def propose_cold_wave_incident(
    plan_id: str,
    req: ColdWaveProposeRequest,
    store: Optional[SeatingPlanStore] = None,
    actor_sub: Optional[str] = None,
) -> ColdWaveProposalResponse:
    """
    Generate and persist a pending Cold Wave incident proposal without altering active
    assignments or active seating version. Increments revision exactly once on valid persist.
    """
    active_store = store or get_plan_store()
    current = get_stored_plan(plan_id, active_store, actor_sub=actor_sub)

    if current.pending_cold_wave_proposal is not None:
        raise OptimisticConcurrencyError(
            f"Plan '{plan_id}' already has pending Cold Wave proposal '{current.pending_cold_wave_proposal.proposal_id}'. "
            "Approve or reject the existing proposal first."
        )
    if req.expected_revision is not None and current.revision != req.expected_revision:
        raise OptimisticConcurrencyError(
            f"Stale revision on plan '{plan_id}': expected revision {req.expected_revision}, found {current.revision}."
        )

    previous_zones = [z.model_copy(deep=True) for z in current.venue.zones]
    proposed_venue = current.venue.model_copy(deep=True)
    target_zone = proposed_venue.get_zone(req.zone_id)  # Raises ValueError if unknown
    target_zone.operational_state = req.operational_state
    proposed_zones = [z.model_copy(deep=True) for z in proposed_venue.zones]

    prev_assignments = {a.guest_id: a.table_id for a in current.assignments}
    cw_res = run_cold_wave_incident_optimization(
        venue=proposed_venue,
        guests=current.active_guests,
        previous_assignments=prev_assignments,
        allow_pin_override=req.allow_pin_override,
        time_limit_seconds=req.time_limit_seconds,
        num_workers=req.num_workers,
        weights=DEFAULT_WEIGHTS,
    )

    if (
        cw_res.plan is None
        or cw_res.validation_report is None
        or not cw_res.validation_report.is_hard_valid
    ):
        return ColdWaveProposalResponse(
            plan_id=plan_id,
            proposal_created=False,
            current_version=current.version,
            current_revision=current.revision,
            solver_status=cw_res.solver_status,
            validation_status=cw_res.validation_status,
            is_optimal_proven=False,
            stage_statuses=cw_res.stage_statuses,
            proposal=None,
            diagnostics=cw_res.diagnostics,
        )

    now = datetime.now(timezone.utc)
    proposal = ColdWaveProposal(
        proposal_id=f"cwp-{uuid4().hex[:12]}",
        plan_id=plan_id,
        base_version=current.version,
        base_revision=current.revision,
        target_zone_id=req.zone_id,
        target_operational_state=req.operational_state,
        previous_zones=previous_zones,
        proposed_zones=proposed_zones,
        allow_pin_override=req.allow_pin_override,
        proposed_assignments=cw_res.plan.assignments,
        proposed_table_summaries=cw_res.plan.table_summaries,
        proposed_validation_report=cw_res.validation_report,
        solver_status=cw_res.solver_status,
        is_optimal_proven=cw_res.is_optimal_proven,
        stage_statuses=cw_res.stage_statuses,
        unprotected_count=cw_res.unprotected_count if cw_res.unprotected_count is not None else 0,
        requires_warm_unprotected_count=(
            cw_res.requires_warm_unprotected_count
            if cw_res.requires_warm_unprotected_count is not None
            else 0
        ),
        cold_sensitive_unprotected_count=(
            cw_res.cold_sensitive_unprotected_count
            if cw_res.cold_sensitive_unprotected_count is not None
            else 0
        ),
        pin_override_count=cw_res.pin_override_count if cw_res.pin_override_count is not None else 0,
        weighted_movement_cost=cw_res.weighted_movement_cost,
        comfort_objective_value=cw_res.comfort_objective_value,
        solve_duration_ms=cw_res.solve_duration_ms,
        unprotected_guests=cw_res.unprotected_guests,
        overridden_pins=cw_res.overridden_pins,
        diagnostics=cw_res.diagnostics,
        created_at=now,
    )

    updated_snapshot = current.model_copy(
        deep=True,
        update={
            "revision": current.revision + 1,
            "pending_cold_wave_proposal": proposal,
            "updated_at": now,
        },
    )
    active_store.save_plan(
        updated_snapshot,
        expected_version=current.version,
        expected_revision=current.revision,
        require_no_pending_proposal=True,
    )

    return ColdWaveProposalResponse(
        plan_id=plan_id,
        proposal_created=True,
        current_version=current.version,
        current_revision=updated_snapshot.revision,
        solver_status=proposal.solver_status,
        validation_status=proposal.proposed_validation_report.status,
        is_optimal_proven=proposal.is_optimal_proven,
        stage_statuses=proposal.stage_statuses,
        proposal=proposal,
        diagnostics=proposal.diagnostics,
    )


def get_pending_cold_wave_proposal(
    plan_id: str,
    store: Optional[SeatingPlanStore] = None,
    actor_sub: Optional[str] = None,
) -> ColdWaveProposal:
    """Retrieve the currently pending Cold Wave proposal for a stored plan."""
    current = get_stored_plan(plan_id, store=store, actor_sub=actor_sub)
    if current.pending_cold_wave_proposal is None:
        raise ProposalNotFoundError(f"Plan '{plan_id}' has no pending Cold Wave proposal.")
    return current.pending_cold_wave_proposal.model_copy(deep=True)


def approve_cold_wave_proposal(
    plan_id: str,
    req: ColdWaveDecisionRequest,
    store: Optional[SeatingPlanStore] = None,
    actor_sub: Optional[str] = None,
) -> StoredSeatingPlan:
    """
    Atomically validate and apply the pending Cold Wave proposal.
    Increments revision exactly once; increments active seating version ONLY if guest
    table assignments actually change.
    """
    active_store = store or get_plan_store()
    current = get_stored_plan(plan_id, active_store, actor_sub=actor_sub)
    proposal = current.pending_cold_wave_proposal
    if proposal is None:
        raise ProposalNotFoundError(f"Plan '{plan_id}' has no pending Cold Wave proposal.")

    if proposal.proposal_id != req.proposal_id:
        raise OptimisticConcurrencyError(
            f"Pending Cold Wave proposal mismatch on plan '{plan_id}': "
            f"expected '{req.proposal_id}', found '{proposal.proposal_id}'."
        )
    if req.expected_version is not None and current.version != req.expected_version:
        raise OptimisticConcurrencyError(
            f"Stale version on plan '{plan_id}': expected {req.expected_version}, found {current.version}."
        )
    if req.expected_revision is not None and current.revision != req.expected_revision:
        raise OptimisticConcurrencyError(
            f"Stale revision on plan '{plan_id}': expected {req.expected_revision}, found {current.revision}."
        )
    if proposal.base_version != current.version or current.revision != proposal.base_revision + 1:
        raise OptimisticConcurrencyError(
            f"Pending proposal '{proposal.proposal_id}' has invalid lifecycle revision state "
            f"(base_version={proposal.base_version}, base_revision={proposal.base_revision}, "
            f"current_version={current.version}, current_revision={current.revision})."
        )

    proposed_map: Dict[str, str] = {}
    for assignment in proposal.proposed_assignments:
        if assignment.guest_id in proposed_map:
            raise ValueError(
                f"Pending proposal '{proposal.proposal_id}' contains duplicate assignment for '{assignment.guest_id}'."
            )
        proposed_map[assignment.guest_id] = assignment.table_id

    approved_venue = Venue(
        venue_id=current.venue.venue_id,
        name=current.venue.name,
        zones=[z.model_copy(deep=True) for z in proposal.proposed_zones],
        tables=[t.model_copy(deep=True) for t in current.venue.tables],
        default_max_wheelchairs_per_accessible_table=current.venue.default_max_wheelchairs_per_accessible_table,
        notes=current.venue.notes,
    )
    guest_map, table_map, _ = validate_cross_references(
        approved_venue,
        current.active_guests,
        allow_incident_pin_override=True,
    )
    report = validate_cold_wave_plan(
        venue=approved_venue,
        guests=current.active_guests,
        guest_table_map=proposed_map,
        overridden_pins=proposal.overridden_pins,
        allow_pin_override=proposal.allow_pin_override,
        weights=DEFAULT_WEIGHTS,
    )
    if not report.is_hard_valid:
        raise ValueError(
            f"Pending Cold Wave proposal '{proposal.proposal_id}' failed independent validation: "
            f"{[v.code for v in report.hard_violations]}"
        )

    current_map = {a.guest_id: a.table_id for a in current.assignments}
    arrangement_changed = current_map != proposed_map
    new_version = current.version + 1 if arrangement_changed else current.version
    new_revision = current.revision + 1
    next_plan = build_seating_plan_from_map(approved_venue, guest_map, table_map, proposed_map)

    approved_snapshot = current.model_copy(
        deep=True,
        update={
            "version": new_version,
            "revision": new_revision,
            "venue": approved_venue,
            "assignments": next_plan.assignments,
            "table_summaries": next_plan.table_summaries,
            "validation_report": report,
            "pending_cold_wave_proposal": None,
            "updated_at": datetime.now(timezone.utc),
        },
    )
    active_store.save_plan(
        approved_snapshot,
        expected_version=current.version,
        expected_revision=current.revision,
        expected_pending_proposal_id=proposal.proposal_id,
    )
    return approved_snapshot


def reject_cold_wave_proposal(
    plan_id: str,
    req: ColdWaveDecisionRequest,
    store: Optional[SeatingPlanStore] = None,
    actor_sub: Optional[str] = None,
) -> StoredSeatingPlan:
    """
    Atomically reject and clear the matching pending Cold Wave proposal without modifying
    active seating assignments or active seating version. Increments revision exactly once.
    """
    active_store = store or get_plan_store()
    current = get_stored_plan(plan_id, active_store, actor_sub=actor_sub)
    proposal = current.pending_cold_wave_proposal
    if proposal is None:
        raise ProposalNotFoundError(f"Plan '{plan_id}' has no pending Cold Wave proposal.")

    if proposal.proposal_id != req.proposal_id:
        raise OptimisticConcurrencyError(
            f"Pending Cold Wave proposal mismatch on plan '{plan_id}': "
            f"expected '{req.proposal_id}', found '{proposal.proposal_id}'."
        )
    if req.expected_version is not None and current.version != req.expected_version:
        raise OptimisticConcurrencyError(
            f"Stale version on plan '{plan_id}': expected {req.expected_version}, found {current.version}."
        )
    if req.expected_revision is not None and current.revision != req.expected_revision:
        raise OptimisticConcurrencyError(
            f"Stale revision on plan '{plan_id}': expected {req.expected_revision}, found {current.revision}."
        )

    rejected_snapshot = current.model_copy(
        deep=True,
        update={
            "revision": current.revision + 1,
            "pending_cold_wave_proposal": None,
            "updated_at": datetime.now(timezone.utc),
        },
    )
    active_store.save_plan(
        rejected_snapshot,
        expected_version=current.version,
        expected_revision=current.revision,
        expected_pending_proposal_id=proposal.proposal_id,
    )
    return rejected_snapshot

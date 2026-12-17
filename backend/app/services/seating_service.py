"""Service orchestration for venue validation, seating optimization, and RSVP delta reoptimization."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Dict, List, Optional
from uuid import uuid4

from app.core.config import get_settings
from app.core.weights import DEFAULT_WEIGHTS
from app.models.api_schemas import (
    CreatePlanRequest,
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
    OptimizationResult,
    ReoptimizationResult,
    RsvpChangeRequest,
    StoredSeatingPlan,
    ValidationStatus,
    ZoneType,
    apply_rsvp_changes,
    validate_cross_references,
)
from app.optimizer.cpsat_solver import reoptimize_seating, run_preflight_checks, solve_seating
from app.services.movement import build_movement_report
from app.services.validator import (
    build_seating_plan_from_map,
    validate_reoptimization_invariants,
    validate_seating_plan,
)
from app.storage.base import SeatingPlanStore, get_plan_store


class PlanNotFoundError(LookupError):
    """Raised when a requested plan_id does not exist in storage."""


class PlanInfeasibleOrTimeoutError(ValueError):
    """Raised when initial plan creation cannot produce a valid seating plan."""

    def __init__(self, status: ValidationStatus, diagnostics: List[str]) -> None:
        self.validation_status = status
        self.diagnostics = diagnostics
        super().__init__(f"{status.value}: {' | '.join(diagnostics)}")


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
) -> StoredSeatingPlan:
    """Create, optimize, independently validate, and store an initial versioned seating plan."""
    active_store = store or get_plan_store()
    plan_id = (req.plan_id.strip() if req.plan_id else "") or f"plan-{uuid4().hex[:12]}"
    if active_store.get_plan(plan_id) is not None:
        raise ValueError(f"Plan '{plan_id}' already exists.")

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
        version=1,
        venue=req.venue.model_copy(deep=True),
        active_guests=[g.model_copy(deep=True) for g in req.guests],
        assignments=opt_res.plan.assignments,
        table_summaries=opt_res.plan.table_summaries,
        validation_report=opt_res.validation_report,
        pending_rsvp_changes=None,
        created_at=now,
        updated_at=now,
    )
    active_store.save_plan(stored)
    return stored


def get_stored_plan(plan_id: str, store: Optional[SeatingPlanStore] = None) -> StoredSeatingPlan:
    """Retrieve a versioned seating plan by ID."""
    active_store = store or get_plan_store()
    found = active_store.get_plan(plan_id)
    if found is None:
        raise PlanNotFoundError(f"Plan '{plan_id}' not found.")
    return found


def stage_rsvp_changes(
    plan_id: str,
    changes: RsvpChangeRequest,
    store: Optional[SeatingPlanStore] = None,
) -> RsvpStageResponse:
    """
    Validate RSVP changes against the stored plan and stage them without
    mutating the active valid assignments until reoptimization succeeds.
    """
    active_store = store or get_plan_store()
    current = get_stored_plan(plan_id, active_store)

    next_guests, added_ids, cancelled_ids, updated_ids = apply_rsvp_changes(
        current.venue,
        current.active_guests,
        changes,
    )

    updated_snapshot = current.model_copy(
        deep=True,
        update={
            "pending_rsvp_changes": changes.model_copy(deep=True),
            "updated_at": datetime.now(timezone.utc),
        },
    )
    active_store.save_plan(updated_snapshot)

    return RsvpStageResponse(
        plan_id=plan_id,
        current_version=current.version,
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
) -> ReoptimizationResult:
    """
    Apply staged or inline RSVP deltas and run minimal-perturbation reoptimization.
    Preserves the previous valid plan untouched if reoptimization fails or times out.
    """
    active_store = store or get_plan_store()
    current = get_stored_plan(plan_id, active_store)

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
        version=new_version,
        venue=current.venue.model_copy(deep=True),
        active_guests=next_guests,
        assignments=new_seating_plan.assignments,
        table_summaries=new_seating_plan.table_summaries,
        validation_report=validation_report,
        pending_rsvp_changes=None,
        created_at=current.created_at,
        updated_at=now,
    )
    active_store.save_plan(stored_next)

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

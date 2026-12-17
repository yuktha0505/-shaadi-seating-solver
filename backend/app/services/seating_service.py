"""Service orchestration linking venue validation, optimization, and independent auditing."""

from __future__ import annotations

from typing import Dict, List, Optional

from app.core.config import get_settings
from app.core.weights import DEFAULT_WEIGHTS
from app.models.api_schemas import (
    SeatingOptimizeRequest,
    SeatingValidateRequest,
    SeatingValidateResponse,
    VenueMetrics,
    VenueValidateRequest,
    VenueValidateResponse,
)
from app.models.domain import (
    OptimizationResult,
    ValidationStatus,
    ZoneType,
    validate_cross_references,
)
from app.optimizer.cpsat_solver import run_preflight_checks, solve_seating
from app.services.validator import build_seating_plan_from_map, validate_seating_plan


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
    """
    Validate inputs, run CP-SAT optimization, and independently verify the returned plan.
    """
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
        if solver_out.solver_status == "INFEASIBLE":
            v_status = ValidationStatus.INFEASIBLE
        else:
            v_status = ValidationStatus.SOLVER_TIMEOUT_OR_UNKNOWN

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

    # Independent verification (never trust solver blindly)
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

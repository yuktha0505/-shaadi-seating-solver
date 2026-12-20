"""Modular OR-Tools CP-SAT seating optimization and minimal-perturbation engine."""

from __future__ import annotations

import time
from collections import defaultdict
from dataclasses import dataclass
from typing import Dict, List, Optional, Set, Tuple

from ortools.sat.python import cp_model

from app.core.weights import DEFAULT_WEIGHTS, ObjectiveWeights
from app.models.domain import (
    ComfortRequirement,
    Guest,
    PinOverrideRecord,
    Table,
    Venue,
    ZoneOperationalState,
    ZoneType,
    evaluate_table_comfort_outcome,
)
from app.optimizer.warm_start import build_warm_start_hints


@dataclass
class SolverOutput:
    """Raw output from the CP-SAT optimization run."""

    solver_status: str
    assignment_map: Optional[Dict[str, str]]
    objective_value: Optional[float]
    solve_duration_ms: float
    diagnostics: List[str]


@dataclass
class ColdWaveSolverOutput:
    """Structured output from the 4-stage lexicographic Cold Wave incident optimizer."""

    solver_status: str
    is_optimal_proven: bool
    stage_statuses: Dict[str, str]
    assignment_map: Optional[Dict[str, str]]
    unprotected_count: Optional[int]
    requires_warm_unprotected_count: Optional[int]
    cold_sensitive_unprotected_count: Optional[int]
    pin_override_count: Optional[int]
    weighted_movement_cost: Optional[float]
    comfort_objective_value: Optional[float]
    overridden_pins: List[PinOverrideRecord]
    solve_duration_ms: float
    diagnostics: List[str]


def run_preflight_checks(
    venue: Venue,
    guests: List[Guest],
    guest_map: Dict[str, Guest],
    table_map: Dict[str, Table],
    incompat_pairs: List[Tuple[str, str]],
) -> List[str]:
    """
    Fast O(N) arithmetic feasibility checks before constructing CP-SAT variables.
    Returns list of human-readable infeasibility reasons (empty if bounds pass).
    """
    reasons: List[str] = []
    total_capacity = sum(t.capacity for t in venue.tables)
    if len(guests) > total_capacity:
        reasons.append(
            f"Total guests ({len(guests)}) exceed total venue capacity ({total_capacity})."
        )

    default_wc = venue.default_max_wheelchairs_per_accessible_table
    wc_guests = [g for g in guests if g.wheelchair_required]
    total_wc_slots = sum(t.effective_max_wheelchairs(default_wc) for t in venue.tables)
    if len(wc_guests) > total_wc_slots:
        reasons.append(
            f"Wheelchair guests ({len(wc_guests)}) exceed accessible wheelchair slots ({total_wc_slots})."
        )

    pinned_per_table: Dict[str, List[Guest]] = defaultdict(list)
    for g in guests:
        pin = g.preferences.pinned_table_id
        if pin is not None:
            pinned_per_table[pin].append(g)

    incompat_set = {tuple(sorted(p)) for p in incompat_pairs}
    for tid, pinned_guests in pinned_per_table.items():
        tbl = table_map[tid]
        if len(pinned_guests) > tbl.capacity:
            reasons.append(
                f"Table '{tid}' has {len(pinned_guests)} pinned guests exceeding capacity {tbl.capacity}."
            )
        wc_pinned = [g.guest_id for g in pinned_guests if g.wheelchair_required]
        if wc_pinned and not tbl.wheelchair_accessible:
            reasons.append(
                f"Wheelchair guest(s) {wc_pinned} pinned to non-accessible table '{tid}'."
            )
        elif len(wc_pinned) > tbl.effective_max_wheelchairs(default_wc):
            reasons.append(
                f"Table '{tid}' has {len(wc_pinned)} pinned wheelchair guests exceeding limit "
                f"{tbl.effective_max_wheelchairs(default_wc)}."
            )
        for i in range(len(pinned_guests)):
            for j in range(i + 1, len(pinned_guests)):
                pair = tuple(sorted((pinned_guests[i].guest_id, pinned_guests[j].guest_id)))
                if pair in incompat_set:
                    reasons.append(
                        f"Incompatible guests '{pair[0]}' and '{pair[1]}' are both pinned to table '{tid}'."
                    )

    return reasons


def _build_base_cpsat_model(
    venue: Venue,
    guests: List[Guest],
    incompat_pairs: List[Tuple[str, str]],
    weights: ObjectiveWeights,
) -> Tuple[
    cp_model.CpModel,
    Dict[Tuple[str, str], cp_model.IntVar],
    cp_model.LinearExpr,
    List[Tuple[str, List[str], cp_model.IntVar]],
]:
    """
    Construct CP-SAT model with pruned valid variables, all hard constraints,
    and soft preference objective.
    """
    model = cp_model.CpModel()
    default_wc = venue.default_max_wheelchairs_per_accessible_table

    # Create decision variables ONLY for domain-valid (guest, table) pairs
    x: Dict[Tuple[str, str], cp_model.IntVar] = {}
    guest_valid_tables: Dict[str, List[str]] = {}
    table_valid_guests: Dict[str, List[str]] = defaultdict(list)

    for g in guests:
        pin = g.preferences.pinned_table_id
        allowed: List[str] = []
        for t in venue.tables:
            if pin is not None and t.table_id != pin:
                continue
            if g.wheelchair_required and not t.wheelchair_accessible:
                continue
            var = model.new_bool_var(f"x_{g.guest_id}_{t.table_id}")
            x[(g.guest_id, t.table_id)] = var
            allowed.append(t.table_id)
            table_valid_guests[t.table_id].append(g.guest_id)
        guest_valid_tables[g.guest_id] = allowed

    # Hard constraint 1: Each guest assigned to exactly one valid table
    for g in guests:
        allowed_vars = [x[(g.guest_id, tid)] for tid in guest_valid_tables[g.guest_id]]
        model.add_exactly_one(allowed_vars)

    # Hard constraint 2: Physical table capacity
    for tbl in venue.tables:
        g_vars = [x[(gid, tbl.table_id)] for gid in table_valid_guests[tbl.table_id]]
        if g_vars:
            model.add(sum(g_vars) <= tbl.capacity)

    # Hard constraint 3: Per-table wheelchair capacity limit
    wc_guests = [g for g in guests if g.wheelchair_required]
    for tbl in venue.tables:
        if tbl.wheelchair_accessible and wc_guests:
            wc_vars = [
                x[(g.guest_id, tbl.table_id)]
                for g in wc_guests
                if (g.guest_id, tbl.table_id) in x
            ]
            if wc_vars:
                max_wc = tbl.effective_max_wheelchairs(default_wc)
                model.add(sum(wc_vars) <= max_wc)

    # Hard constraint 4: Incompatible guest pairs must not share a table
    for u, v in incompat_pairs:
        for t in venue.tables:
            xu = x.get((u, t.table_id))
            xv = x.get((v, t.table_id))
            if xu is not None and xv is not None:
                model.add(xu + xv <= 1)

    # Weighted soft preference objective
    obj_terms: List[cp_model.LinearExpr] = []
    table_map = {t.table_id: t for t in venue.tables}

    for g in guests:
        for tid in guest_valid_tables[g.guest_id]:
            tbl = table_map[tid]
            w = 0
            if g.elderly:
                if tbl.is_warm_sheltered():
                    w += weights.elderly_warm_sheltered_bonus
                elif tbl.draught_exposed or tbl.zone == ZoneType.COLD_DRAUGHT:
                    w += weights.elderly_draught_penalty

            if g.vip and tbl.zone in (ZoneType.VIP_STAGE, ZoneType.WARM_HEATED):
                w += weights.vip_preferred_zone_bonus

            if g.preferences.preferred_zones and tbl.zone in g.preferences.preferred_zones:
                w += weights.preferred_zone_match_bonus

            if g.preferences.prefer_warm_seating and tbl.is_warm_sheltered():
                w += weights.warm_preference_bonus

            if g.preferences.prefer_quiet_zone and tbl.zone != ZoneType.VIP_STAGE:
                w += weights.quiet_zone_bonus

            if w != 0:
                obj_terms.append(w * x[(g.guest_id, tid)])

    # Family / companion grouping soft preference (uses implications so solver maximizes cleanly)
    fam_groups: Dict[str, List[Guest]] = defaultdict(list)
    for g in guests:
        if g.family_group_id and g.preferences.prefer_with_family:
            fam_groups[g.family_group_id].append(g)

    fam_intact_records: List[Tuple[str, List[str], cp_model.IntVar]] = []
    for fid, members in fam_groups.items():
        if len(members) <= 1:
            continue
        member_ids = [m.guest_id for m in members]
        intact_vars: List[cp_model.IntVar] = []
        for tbl in venue.tables:
            if len(member_ids) > tbl.capacity:
                continue
            if not all((mid, tbl.table_id) in x for mid in member_ids):
                continue
            z = model.new_bool_var(f"fam_intact_{fid}_{tbl.table_id}")
            for mid in member_ids:
                model.add_implication(z, x[(mid, tbl.table_id)])
            intact_vars.append(z)
            fam_intact_records.append((tbl.table_id, member_ids, z))

        if intact_vars:
            # At most one table can host the whole family intact
            model.add(sum(intact_vars) <= 1)
            obj_terms.append(weights.family_cohesion_bonus * sum(intact_vars))
        elif len(member_ids) <= 16:
            # Pairwise cohesion fallback only when a large family cannot fit on any single table
            for i in range(len(member_ids)):
                for j in range(i + 1, len(member_ids)):
                    u, v = member_ids[i], member_ids[j]
                    for tbl in venue.tables:
                        xu = x.get((u, tbl.table_id))
                        xv = x.get((v, tbl.table_id))
                        if xu is not None and xv is not None:
                            p_uv = model.new_bool_var(f"fam_pair_{u}_{v}_{tbl.table_id}")
                            model.add_implication(p_uv, xu)
                            model.add_implication(p_uv, xv)
                            obj_terms.append(weights.family_pair_bonus * p_uv)

    soft_expr: cp_model.LinearExpr = sum(obj_terms) if obj_terms else 0
    return model, x, soft_expr, fam_intact_records


def _apply_hints(
    model: cp_model.CpModel,
    x: Dict[Tuple[str, str], cp_model.IntVar],
    guests: List[Guest],
    table_ids: List[str],
    hints: Dict[str, str],
    fam_intact_records: Optional[List[Tuple[str, List[str], cp_model.IntVar]]] = None,
) -> None:
    model.clear_hints()
    for g in guests:
        hint_tid = hints.get(g.guest_id)
        if hint_tid is not None:
            for tid in table_ids:
                var = x.get((g.guest_id, tid))
                if var is not None:
                    model.add_hint(var, 1 if tid == hint_tid else 0)
    if fam_intact_records:
        for tid, member_ids, z in fam_intact_records:
            all_here = all(hints.get(mid) == tid for mid in member_ids)
            model.add_hint(z, 1 if all_here else 0)


def _extract_assignments(
    solver: cp_model.CpSolver,
    x: Dict[Tuple[str, str], cp_model.IntVar],
    guests: List[Guest],
    table_ids: List[str],
) -> Dict[str, str]:
    assignment_map: Dict[str, str] = {}
    for g in guests:
        for tid in table_ids:
            var = x.get((g.guest_id, tid))
            if var is not None and solver.value(var) == 1:
                assignment_map[g.guest_id] = tid
                break
    return assignment_map


def solve_seating(
    venue: Venue,
    guests: List[Guest],
    guest_map: Dict[str, Guest],
    table_map: Dict[str, Table],
    incompat_pairs: List[Tuple[str, str]],
    time_limit_seconds: float = 5.0,
    num_workers: int = 4,
    weights: ObjectiveWeights = DEFAULT_WEIGHTS,
) -> SolverOutput:
    """
    Solve the winter-aware wedding seating allocation problem using OR-Tools CP-SAT.
    """
    t0 = time.perf_counter()
    diagnostics: List[str] = []

    preflight_errors = run_preflight_checks(venue, guests, guest_map, table_map, incompat_pairs)
    if preflight_errors:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return SolverOutput(
            solver_status="INFEASIBLE",
            assignment_map=None,
            objective_value=None,
            solve_duration_ms=elapsed_ms,
            diagnostics=preflight_errors,
        )

    model, x, soft_expr, fam_records = _build_base_cpsat_model(
        venue, guests, incompat_pairs, weights
    )
    table_ids = [t.table_id for t in venue.tables]

    hints = build_warm_start_hints(venue, guests, guest_map, table_map, incompat_pairs, weights)
    _apply_hints(model, x, guests, table_ids, hints, fam_records)

    if not isinstance(soft_expr, int) or soft_expr != 0:
        model.maximize(soft_expr)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_seconds
    solver.parameters.num_workers = num_workers
    if len(guests) >= 150:
        # Prevent heavy multi-pass presolve/probing from consuming short time budgets on large venues
        solver.parameters.cp_model_probing_level = 0
        solver.parameters.symmetry_level = 1

    status = solver.solve(model)
    status_name = solver.status_name(status)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        assignment_map = _extract_assignments(solver, x, guests, table_ids)
        if status == cp_model.FEASIBLE:
            diagnostics.append(
                f"Solver returned feasible solution within {time_limit_seconds}s time limit (not proven optimal)."
            )
        return SolverOutput(
            solver_status=status_name,
            assignment_map=assignment_map,
            objective_value=float(solver.objective_value),
            solve_duration_ms=elapsed_ms,
            diagnostics=diagnostics,
        )

    if status == cp_model.INFEASIBLE:
        diagnostics.append(
            "No seating assignment satisfies all hard constraints simultaneously."
        )
    else:
        diagnostics.append(
            f"Solver exited with status '{status_name}' before finding a valid assignment within {time_limit_seconds}s."
        )

    return SolverOutput(
        solver_status=status_name,
        assignment_map=None,
        objective_value=None,
        solve_duration_ms=elapsed_ms,
        diagnostics=diagnostics,
    )


def reoptimize_seating(
    venue: Venue,
    guests: List[Guest],
    guest_map: Dict[str, Guest],
    table_map: Dict[str, Table],
    incompat_pairs: List[Tuple[str, str]],
    previous_assignments: Dict[str, str],
    updated_guest_ids: Optional[Set[str]] = None,
    minimize_movement: bool = True,
    time_limit_seconds: float = 5.0,
    num_workers: int = 4,
    weights: ObjectiveWeights = DEFAULT_WEIGHTS,
) -> SolverOutput:
    """
    Reoptimize seating after RSVP changes.

    When minimize_movement=True, uses a two-stage lexicographic CP-SAT strategy:
      - Stage 1 (up to 60% of time budget): minimize weighted churn of existing guests
        via explicit binary movement variables moved_g = 1 - x[g, prev_table].
      - Stage 2 (remaining time budget): enforce total_move_cost <= stage1_best_cost and
        maximize winter comfort & family cohesion starting from Stage 1's incumbent.

    When minimize_movement=False, performs a fresh full reoptimization without churn penalty.
    """
    if not minimize_movement:
        return solve_seating(
            venue=venue,
            guests=guests,
            guest_map=guest_map,
            table_map=table_map,
            incompat_pairs=incompat_pairs,
            time_limit_seconds=time_limit_seconds,
            num_workers=num_workers,
            weights=weights,
        )

    t0 = time.perf_counter()
    diagnostics: List[str] = []
    updated_ids = updated_guest_ids or set()

    preflight_errors = run_preflight_checks(venue, guests, guest_map, table_map, incompat_pairs)
    if preflight_errors:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return SolverOutput(
            solver_status="INFEASIBLE",
            assignment_map=None,
            objective_value=None,
            solve_duration_ms=elapsed_ms,
            diagnostics=preflight_errors,
        )

    model, x, soft_expr, fam_records = _build_base_cpsat_model(
        venue, guests, incompat_pairs, weights
    )
    table_ids = [t.table_id for t in venue.tables]

    hints = build_warm_start_hints(
        venue,
        guests,
        guest_map,
        table_map,
        incompat_pairs,
        weights,
        preferred_existing_assignments=previous_assignments,
    )

    move_terms: List[cp_model.LinearExpr] = []
    moved_vars: List[Tuple[str, str, cp_model.IntVar]] = []
    for g in guests:
        prev_tid = previous_assignments.get(g.guest_id)
        if prev_tid is None or prev_tid not in table_map:
            continue
        prev_var = x.get((g.guest_id, prev_tid))
        moved_g = model.new_bool_var(f"moved_{g.guest_id}")
        if prev_var is None:
            # Guest can no longer stay at prev_tid due to hard pin or accessibility update
            model.add(moved_g == 1)
        else:
            model.add(moved_g == 1 - prev_var)

        if g.guest_id in updated_ids:
            w_move = weights.move_weight_updated_guest
        elif g.vip:
            w_move = weights.move_weight_vip
        elif g.elderly:
            w_move = weights.move_weight_elderly
        else:
            w_move = weights.move_weight_standard
        move_terms.append(w_move * moved_g)
        moved_vars.append((g.guest_id, prev_tid, moved_g))

    _apply_hints(model, x, guests, table_ids, hints, fam_records)
    for gid, prev_tid, moved_g in moved_vars:
        model.add_hint(moved_g, 0 if hints.get(gid) == prev_tid else 1)

    if not move_terms:
        if not isinstance(soft_expr, int) or soft_expr != 0:
            model.maximize(soft_expr)
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = time_limit_seconds
        solver.parameters.num_workers = num_workers
        status = solver.solve(model)
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return SolverOutput(
                solver_status=solver.status_name(status),
                assignment_map=_extract_assignments(solver, x, guests, table_ids),
                objective_value=float(solver.objective_value),
                solve_duration_ms=elapsed_ms,
                diagnostics=diagnostics,
            )
        return SolverOutput(
            solver_status=solver.status_name(status),
            assignment_map=None,
            objective_value=None,
            solve_duration_ms=elapsed_ms,
            diagnostics=[f"Solver exited with status '{solver.status_name(status)}'."],
        )

    total_move_expr = sum(move_terms)

    # Stage 1: Minimize weighted movement cost
    stage1_budget = max(0.01, time_limit_seconds * 0.6)
    model.minimize(total_move_expr)
    solver1 = cp_model.CpSolver()
    solver1.parameters.max_time_in_seconds = stage1_budget
    solver1.parameters.num_workers = num_workers
    if len(guests) >= 150:
        solver1.parameters.cp_model_probing_level = 0
        solver1.parameters.symmetry_level = 1
    status1 = solver1.solve(model)
    status1_name = solver1.status_name(status1)

    if status1 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        if status1 == cp_model.INFEASIBLE:
            diagnostics.append("No seating assignment satisfies all hard constraints after RSVP updates.")
        else:
            diagnostics.append(
                f"Stage 1 movement-minimization solver exited with status '{status1_name}' within {stage1_budget:.2f}s."
            )
        return SolverOutput(
            solver_status=status1_name,
            assignment_map=None,
            objective_value=None,
            solve_duration_ms=elapsed_ms,
            diagnostics=diagnostics,
        )

    best_move_cost = int(round(solver1.objective_value))
    stage1_map = _extract_assignments(solver1, x, guests, table_ids)

    # Stage 2: Lock movement <= best_move_cost and maximize winter comfort & family cohesion
    elapsed_stage1 = time.perf_counter() - t0
    stage2_budget = max(0.15, time_limit_seconds - elapsed_stage1)

    model.add(total_move_expr <= best_move_cost)
    _apply_hints(model, x, guests, table_ids, stage1_map, fam_records)
    for gid, prev_tid, moved_g in moved_vars:
        model.add_hint(moved_g, 0 if stage1_map.get(gid) == prev_tid else 1)

    if not isinstance(soft_expr, int) or soft_expr != 0:
        model.maximize(soft_expr)
    else:
        model.minimize(total_move_expr)

    solver2 = cp_model.CpSolver()
    solver2.parameters.max_time_in_seconds = stage2_budget
    solver2.parameters.num_workers = num_workers
    if len(guests) >= 150:
        solver2.parameters.cp_model_probing_level = 0
        solver2.parameters.symmetry_level = 1
    status2 = solver2.solve(model)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    if status2 in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        final_map = _extract_assignments(solver2, x, guests, table_ids)
        if status1 == cp_model.OPTIMAL and status2 == cp_model.OPTIMAL:
            overall_status = "OPTIMAL"
        else:
            overall_status = "FEASIBLE"
            diagnostics.append(
                f"Lexicographic solve returned feasible plan (Stage1={status1_name}, Stage2={solver2.status_name(status2)})."
            )
        diagnostics.append(f"Lexicographic Stage 1 weighted movement cost bound: {best_move_cost}.")
        return SolverOutput(
            solver_status=overall_status,
            assignment_map=final_map,
            objective_value=float(solver2.objective_value),
            solve_duration_ms=elapsed_ms,
            diagnostics=diagnostics,
        )

    diagnostics.append(
        f"Stage 2 comfort optimization exited with '{solver2.status_name(status2)}'; returned Stage 1 minimum-movement solution (cost={best_move_cost})."
    )
    return SolverOutput(
        solver_status="FEASIBLE",
        assignment_map=stage1_map,
        objective_value=None,
        solve_duration_ms=elapsed_ms,
        diagnostics=diagnostics,
    )


def _solve_cp_stage(
    model: cp_model.CpModel,
    time_limit_seconds: float,
    num_workers: int,
    num_guests: int,
) -> Tuple[int, str, cp_model.CpSolver]:
    """Execute one CP-SAT solve stage with standardized resource & large-venue parameters."""
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = max(0.001, time_limit_seconds)
    solver.parameters.num_workers = num_workers
    if num_guests >= 150:
        solver.parameters.cp_model_probing_level = 0
        solver.parameters.symmetry_level = 1
    status = solver.solve(model)
    return status, solver.status_name(status), solver


def _compute_incident_outcome_metrics(
    venue: Venue,
    guests: List[Guest],
    table_map: Dict[str, Table],
    assignment_map: Dict[str, str],
    previous_assignments: Dict[str, str],
    updated_ids: Set[str],
    weights: ObjectiveWeights,
) -> Tuple[int, int, int, int, float, List[PinOverrideRecord]]:
    """Compute unprotected counts, pin overrides, and movement cost from a valid witness."""
    unprotected_total = 0
    req_warm_unprotected = 0
    cold_sens_unprotected = 0
    overridden_pins: List[PinOverrideRecord] = []
    weighted_move = 0.0

    for g in guests:
        tid = assignment_map[g.guest_id]
        tbl = table_map[tid]
        vz = venue.get_table_zone(tbl)
        outcome, _ = evaluate_table_comfort_outcome(g, tbl, vz, weights=weights)
        if outcome == "UNPROTECTED":
            unprotected_total += 1
            if g.comfort_requirement == ComfortRequirement.REQUIRES_WARM:
                req_warm_unprotected += 1
            elif g.comfort_requirement == ComfortRequirement.COLD_SENSITIVE:
                cold_sens_unprotected += 1

        pin_tid = g.preferences.pinned_table_id
        if pin_tid is not None and tid != pin_tid:
            pin_tbl = table_map[pin_tid]
            pin_zone = venue.get_table_zone(pin_tbl)
            if pin_zone.operational_state == ZoneOperationalState.UNAVAILABLE:
                reason = (
                    f"Pinned table '{pin_tid}' is in UNAVAILABLE physical zone '{pin_zone.zone_id}'."
                )
            elif g.wheelchair_required and not pin_tbl.wheelchair_accessible:
                reason = f"Pinned table '{pin_tid}' is not wheelchair accessible."
            else:
                reason = (
                    f"Stage 2 overridden from '{pin_tid}' to '{tid}' as necessary to achieve "
                    "minimum unprotected guests or satisfy hard capacity/companion constraints."
                )
            overridden_pins.append(
                PinOverrideRecord(
                    guest_id=g.guest_id,
                    guest_name=g.name,
                    pinned_table_id=pin_tid,
                    assigned_table_id=tid,
                    reason=reason,
                )
            )

        prev_tid = previous_assignments.get(g.guest_id)
        if prev_tid is not None and prev_tid != tid:
            if g.guest_id in updated_ids:
                w = weights.move_weight_updated_guest
            elif g.vip:
                w = weights.move_weight_vip
            elif g.comfort_requirement in (
                ComfortRequirement.REQUIRES_WARM,
                ComfortRequirement.COLD_SENSITIVE,
            ):
                w = weights.move_weight_comfort_protected
            elif g.elderly:
                w = weights.move_weight_elderly
            else:
                w = weights.move_weight_standard
            weighted_move += float(w)

    return (
        unprotected_total,
        req_warm_unprotected,
        cold_sens_unprotected,
        len(overridden_pins),
        weighted_move,
        overridden_pins,
    )


def solve_cold_wave_incident(
    venue: Venue,
    guests: List[Guest],
    guest_map: Dict[str, Guest],
    table_map: Dict[str, Table],
    incompat_pairs: List[Tuple[str, str]],
    previous_assignments: Optional[Dict[str, str]] = None,
    updated_guest_ids: Optional[Set[str]] = None,
    allow_pin_override: bool = True,
    time_limit_seconds: float = 5.0,
    num_workers: int = 4,
    weights: ObjectiveWeights = DEFAULT_WEIGHTS,
) -> ColdWaveSolverOutput:
    """
    Solve Cold Wave incident seating using a strict 4-stage lexicographic CP-SAT hierarchy:
      Stage 1: Minimize unprotected protected guests (REQUIRES_WARM tie-break via N_bound).
      Stage 2: Minimize necessary pin overrides.
      Stage 3: Minimize weighted movement from previous_assignments.
      Stage 4: Optimize remaining soft comfort & family preferences.

    Advances to Stage k+1 ONLY when Stage k proves cp_model.OPTIMAL.
    """
    t0 = time.perf_counter()
    diagnostics: List[str] = []
    stage_statuses: Dict[str, str] = {}
    prev_map = previous_assignments or {}
    updated_ids = updated_guest_ids or set()
    default_wc = venue.default_max_wheelchairs_per_accessible_table

    # 1. Partition tables by physical zone operational state (UNAVAILABLE excluded from all seats)
    available_tables: List[Table] = []
    unavailable_tids: Set[str] = set()
    for tbl in venue.tables:
        if venue.get_table_zone(tbl).operational_state == ZoneOperationalState.UNAVAILABLE:
            unavailable_tids.add(tbl.table_id)
        else:
            available_tables.append(tbl)

    # 2. Fast O(N) incident preflight checks on remaining available tables
    preflight_errors: List[str] = []
    avail_capacity = sum(t.capacity for t in available_tables)
    if len(guests) > avail_capacity:
        preflight_errors.append(
            f"Total active guests ({len(guests)}) exceed remaining non-UNAVAILABLE capacity ({avail_capacity})."
        )
    wc_guests = [g for g in guests if g.wheelchair_required]
    avail_wc_slots = sum(t.effective_max_wheelchairs(default_wc) for t in available_tables)
    if len(wc_guests) > avail_wc_slots:
        preflight_errors.append(
            f"Wheelchair guests ({len(wc_guests)}) exceed remaining accessible slots ({avail_wc_slots})."
        )

    if not allow_pin_override:
        incompat_set = {tuple(sorted(p)) for p in incompat_pairs}
        pinned_per_table: Dict[str, List[Guest]] = defaultdict(list)
        for g in guests:
            pin = g.preferences.pinned_table_id
            if pin is not None:
                if pin in unavailable_tids:
                    preflight_errors.append(
                        f"Guest '{g.guest_id}' is pinned to '{pin}' in an UNAVAILABLE zone and pin overrides are disabled."
                    )
                else:
                    pinned_per_table[pin].append(g)
        for tid, pinned_list in pinned_per_table.items():
            ptbl = table_map[tid]
            if len(pinned_list) > ptbl.capacity:
                preflight_errors.append(
                    f"Table '{tid}' has {len(pinned_list)} pinned guests exceeding capacity {ptbl.capacity}."
                )
            wc_pinned = [g.guest_id for g in pinned_list if g.wheelchair_required]
            if wc_pinned and (not ptbl.wheelchair_accessible or len(wc_pinned) > ptbl.effective_max_wheelchairs(default_wc)):
                preflight_errors.append(
                    f"Table '{tid}' wheelchair constraints violated by fixed pinned guests {wc_pinned}."
                )
            for i in range(len(pinned_list)):
                for j in range(i + 1, len(pinned_list)):
                    if tuple(sorted((pinned_list[i].guest_id, pinned_list[j].guest_id))) in incompat_set:
                        preflight_errors.append(
                            f"Incompatible guests '{pinned_list[i].guest_id}' and '{pinned_list[j].guest_id}' are both pinned to '{tid}'."
                        )

    if preflight_errors:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return ColdWaveSolverOutput(
            solver_status="INFEASIBLE",
            is_optimal_proven=False,
            stage_statuses={"stage1": "INFEASIBLE"},
            assignment_map=None,
            unprotected_count=None,
            requires_warm_unprotected_count=None,
            cold_sensitive_unprotected_count=None,
            pin_override_count=None,
            weighted_movement_cost=None,
            comfort_objective_value=None,
            overridden_pins=[],
            solve_duration_ms=elapsed_ms,
            diagnostics=preflight_errors,
        )

    # 3. Build decision variables x[(g, t)] over non-UNAVAILABLE valid tables
    model = cp_model.CpModel()
    x: Dict[Tuple[str, str], cp_model.IntVar] = {}
    guest_valid_tables: Dict[str, List[str]] = {}
    table_valid_guests: Dict[str, List[str]] = defaultdict(list)
    avail_table_ids = [t.table_id for t in available_tables]

    for g in guests:
        pin = g.preferences.pinned_table_id
        allowed: List[str] = []
        for t in available_tables:
            if not allow_pin_override and pin is not None and t.table_id != pin:
                continue
            if g.wheelchair_required and not t.wheelchair_accessible:
                continue
            var = model.new_bool_var(f"cw_x_{g.guest_id}_{t.table_id}")
            x[(g.guest_id, t.table_id)] = var
            allowed.append(t.table_id)
            table_valid_guests[t.table_id].append(g.guest_id)
        guest_valid_tables[g.guest_id] = allowed

        if not allowed:
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            return ColdWaveSolverOutput(
                solver_status="INFEASIBLE",
                is_optimal_proven=False,
                stage_statuses={"stage1": "INFEASIBLE"},
                assignment_map=None,
                unprotected_count=None,
                requires_warm_unprotected_count=None,
                cold_sensitive_unprotected_count=None,
                pin_override_count=None,
                weighted_movement_cost=None,
                comfort_objective_value=None,
                overridden_pins=[],
                solve_duration_ms=elapsed_ms,
                diagnostics=[
                    f"Guest '{g.guest_id}' has zero eligible non-UNAVAILABLE tables."
                ],
            )

    # Hard Constraint 1: Exactly one table per guest
    for g in guests:
        model.add_exactly_one([x[(g.guest_id, tid)] for tid in guest_valid_tables[g.guest_id]])

    # Hard Constraint 2 & 3: Physical capacity and per-table wheelchair slot caps
    for tbl in available_tables:
        g_vars = [x[(gid, tbl.table_id)] for gid in table_valid_guests[tbl.table_id]]
        if g_vars:
            model.add(sum(g_vars) <= tbl.capacity)
        if tbl.wheelchair_accessible and wc_guests:
            wc_vars = [
                x[(g.guest_id, tbl.table_id)]
                for g in wc_guests
                if (g.guest_id, tbl.table_id) in x
            ]
            if wc_vars:
                model.add(sum(wc_vars) <= tbl.effective_max_wheelchairs(default_wc))

    # Hard Constraint 4: Incompatible pairs cannot share any table
    for u, v in incompat_pairs:
        for tid in avail_table_ids:
            xu = x.get((u, tid))
            xv = x.get((v, tid))
            if xu is not None and xv is not None:
                model.add(xu + xv <= 1)

    # Hard Constraint 5: Designated companion_group_id members must share the exact same table
    companion_groups: Dict[str, List[Guest]] = defaultdict(list)
    for g in guests:
        if g.companion_group_id is not None:
            companion_groups[g.companion_group_id].append(g)

    for cg_id, members in companion_groups.items():
        wc_in_group = sum(1 for m in members if m.wheelchair_required)
        common_tids: List[str] = []
        for tbl in available_tables:
            if tbl.capacity < len(members):
                continue
            if wc_in_group > 0 and (
                not tbl.wheelchair_accessible
                or tbl.effective_max_wheelchairs(default_wc) < wc_in_group
            ):
                continue
            if all((m.guest_id, tbl.table_id) in x for m in members):
                common_tids.append(tbl.table_id)

        if not common_tids:
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            return ColdWaveSolverOutput(
                solver_status="INFEASIBLE",
                is_optimal_proven=False,
                stage_statuses={"stage1": "INFEASIBLE"},
                assignment_map=None,
                unprotected_count=None,
                requires_warm_unprotected_count=None,
                cold_sensitive_unprotected_count=None,
                pin_override_count=None,
                weighted_movement_cost=None,
                comfort_objective_value=None,
                overridden_pins=[],
                solve_duration_ms=elapsed_ms,
                diagnostics=[
                    f"Companion group '{cg_id}' has no common eligible non-UNAVAILABLE table."
                ],
            )

        common_set = set(common_tids)
        anchor = members[0]
        for m in members:
            for tid in guest_valid_tables[m.guest_id]:
                if tid not in common_set:
                    model.add(x[(m.guest_id, tid)] == 0)
        for m in members[1:]:
            for tid in common_tids:
                model.add(x[(m.guest_id, tid)] == x[(anchor.guest_id, tid)])

    # 4. Build auxiliary Stage 1, 2, 3, and 4 expressions
    # Stage 1: Unprotected protected guests (REQUIRES_WARM tie-break via N_bound = len(guests) + 1)
    n_bound = len(guests) + 1
    unprotected_all_terms: List[cp_model.LinearExpr] = []
    unprotected_req_terms: List[cp_model.LinearExpr] = []
    unprotected_bools: List[Tuple[str, Set[str], cp_model.IntVar]] = []

    for g in guests:
        if g.comfort_requirement not in (
            ComfortRequirement.REQUIRES_WARM,
            ComfortRequirement.COLD_SENSITIVE,
        ):
            continue
        unprot_tids: Set[str] = set()
        for tid in guest_valid_tables[g.guest_id]:
            tbl = table_map[tid]
            outcome, _ = evaluate_table_comfort_outcome(
                g, tbl, venue.get_table_zone(tbl), weights=weights
            )
            if outcome == "UNPROTECTED":
                unprot_tids.add(tid)
        if not unprot_tids:
            continue
        u_var = model.new_bool_var(f"cw_unprot_{g.guest_id}")
        model.add(u_var == sum(x[(g.guest_id, tid)] for tid in sorted(unprot_tids)))
        unprotected_all_terms.append(n_bound * u_var)
        if g.comfort_requirement == ComfortRequirement.REQUIRES_WARM:
            unprotected_req_terms.append(u_var)
        unprotected_bools.append((g.guest_id, unprot_tids, u_var))

    obj1_expr: cp_model.LinearExpr = (
        sum(unprotected_all_terms) + sum(unprotected_req_terms)
        if (unprotected_all_terms or unprotected_req_terms)
        else 0
    )

    # Stage 2: Pin overrides
    pin_terms: List[cp_model.LinearExpr] = []
    pin_const = 0
    pin_bools: List[Tuple[str, str, cp_model.IntVar]] = []
    for g in guests:
        pin_tid = g.preferences.pinned_table_id
        if pin_tid is None:
            continue
        pin_var = x.get((g.guest_id, pin_tid))
        if pin_var is None:
            pin_const += 1
        else:
            po_var = model.new_bool_var(f"cw_pin_ovr_{g.guest_id}")
            model.add(po_var == 1 - pin_var)
            pin_terms.append(po_var)
            pin_bools.append((g.guest_id, pin_tid, po_var))

    obj2_expr: cp_model.LinearExpr = (sum(pin_terms) + pin_const) if pin_terms else pin_const

    # Stage 3: Weighted movement
    move_terms: List[cp_model.LinearExpr] = []
    move_const = 0
    move_bools: List[Tuple[str, str, cp_model.IntVar]] = []
    for g in guests:
        prev_tid = prev_map.get(g.guest_id)
        if prev_tid is None or prev_tid not in table_map:
            continue
        if g.guest_id in updated_ids:
            w_move = weights.move_weight_updated_guest
        elif g.vip:
            w_move = weights.move_weight_vip
        elif g.comfort_requirement in (
            ComfortRequirement.REQUIRES_WARM,
            ComfortRequirement.COLD_SENSITIVE,
        ):
            w_move = weights.move_weight_comfort_protected
        elif g.elderly:
            w_move = weights.move_weight_elderly
        else:
            w_move = weights.move_weight_standard

        prev_var = x.get((g.guest_id, prev_tid))
        if prev_var is None:
            move_const += w_move
        else:
            mv_var = model.new_bool_var(f"cw_moved_{g.guest_id}")
            model.add(mv_var == 1 - prev_var)
            move_terms.append(w_move * mv_var)
            move_bools.append((g.guest_id, prev_tid, mv_var))

    obj3_expr: cp_model.LinearExpr = (sum(move_terms) + move_const) if move_terms else move_const

    # Stage 4: Remaining soft comfort & family preferences
    soft_terms: List[cp_model.LinearExpr] = []
    for g in guests:
        for tid in guest_valid_tables[g.guest_id]:
            tbl = table_map[tid]
            vz = venue.get_table_zone(tbl)
            w = 0
            if g.elderly:
                if tbl.is_warm_sheltered() and vz.operational_state == ZoneOperationalState.NORMAL:
                    w += weights.elderly_warm_sheltered_bonus
                elif tbl.draught_exposed or tbl.zone == ZoneType.COLD_DRAUGHT:
                    w += weights.elderly_draught_penalty
            if g.vip and tbl.zone in (ZoneType.VIP_STAGE, ZoneType.WARM_HEATED):
                w += weights.vip_preferred_zone_bonus
            if g.preferences.preferred_zones and tbl.zone in g.preferences.preferred_zones:
                w += weights.preferred_zone_match_bonus
            if (
                g.preferences.prefer_warm_seating
                and tbl.is_warm_sheltered()
                and vz.operational_state == ZoneOperationalState.NORMAL
            ):
                w += weights.warm_preference_bonus
            if g.preferences.prefer_quiet_zone and tbl.zone != ZoneType.VIP_STAGE:
                w += weights.quiet_zone_bonus
            _, cw_soft_delta = evaluate_table_comfort_outcome(g, tbl, vz, weights=weights)
            w += cw_soft_delta
            if w != 0:
                soft_terms.append(w * x[(g.guest_id, tid)])

    fam_groups: Dict[str, List[Guest]] = defaultdict(list)
    for g in guests:
        if g.family_group_id and g.preferences.prefer_with_family:
            fam_groups[g.family_group_id].append(g)

    fam_intact_records: List[Tuple[str, List[str], cp_model.IntVar]] = []
    for fid, members in fam_groups.items():
        if len(members) <= 1:
            continue
        member_ids = [m.guest_id for m in members]
        intact_vars: List[cp_model.IntVar] = []
        for tbl in available_tables:
            if len(member_ids) > tbl.capacity:
                continue
            if not all((mid, tbl.table_id) in x for mid in member_ids):
                continue
            z = model.new_bool_var(f"cw_fam_{fid}_{tbl.table_id}")
            for mid in member_ids:
                model.add_implication(z, x[(mid, tbl.table_id)])
            intact_vars.append(z)
            fam_intact_records.append((tbl.table_id, member_ids, z))
        if intact_vars:
            model.add(sum(intact_vars) <= 1)
            soft_terms.append(weights.family_cohesion_bonus * sum(intact_vars))
        elif len(member_ids) <= 16:
            for i in range(len(member_ids)):
                for j in range(i + 1, len(member_ids)):
                    u, v = member_ids[i], member_ids[j]
                    for tbl in available_tables:
                        xu = x.get((u, tbl.table_id))
                        xv = x.get((v, tbl.table_id))
                        if xu is not None and xv is not None:
                            p_uv = model.new_bool_var(f"cw_famp_{u}_{v}_{tbl.table_id}")
                            model.add_implication(p_uv, xu)
                            model.add_implication(p_uv, xv)
                            soft_terms.append(weights.family_pair_bonus * p_uv)

    obj4_expr: cp_model.LinearExpr = sum(soft_terms) if soft_terms else 0

    def _seed_stage_hints(hint_map: Dict[str, str]) -> None:
        _apply_hints(model, x, guests, avail_table_ids, hint_map, fam_intact_records)
        for gid, unprot_tids, u_var in unprotected_bools:
            model.add_hint(u_var, 1 if hint_map.get(gid) in unprot_tids else 0)
        for gid, pin_tid, po_var in pin_bools:
            model.add_hint(po_var, 0 if hint_map.get(gid) == pin_tid else 1)
        for gid, prev_tid, mv_var in move_bools:
            model.add_hint(mv_var, 0 if hint_map.get(gid) == prev_tid else 1)

    def _finalize_witness(
        witness_map: Dict[str, str],
        final_status: str,
        optimal_proven: bool,
        comfort_obj: Optional[float],
    ) -> ColdWaveSolverOutput:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        u_cnt, req_cnt, sens_cnt, po_cnt, mv_cost, ovr_pins = _compute_incident_outcome_metrics(
            venue=venue,
            guests=guests,
            table_map=table_map,
            assignment_map=witness_map,
            previous_assignments=prev_map,
            updated_ids=updated_ids,
            weights=weights,
        )
        return ColdWaveSolverOutput(
            solver_status=final_status,
            is_optimal_proven=optimal_proven,
            stage_statuses=stage_statuses,
            assignment_map=witness_map,
            unprotected_count=u_cnt,
            requires_warm_unprotected_count=req_cnt,
            cold_sensitive_unprotected_count=sens_cnt,
            pin_override_count=po_cnt,
            weighted_movement_cost=mv_cost,
            comfort_objective_value=comfort_obj,
            overridden_pins=ovr_pins,
            solve_duration_ms=elapsed_ms,
            diagnostics=diagnostics,
        )

    # 5. Execute strict 4-stage lexicographic optimization
    init_hints = build_warm_start_hints(
        venue,
        guests,
        guest_map,
        table_map,
        incompat_pairs,
        weights,
        preferred_existing_assignments=prev_map or None,
        excluded_table_ids=unavailable_tids,
    )
    _seed_stage_hints(init_hints)

    def _stage_budget(share: float) -> float:
        remaining = max(0.005, time_limit_seconds - (time.perf_counter() - t0))
        return min(remaining, max(0.15, time_limit_seconds * share))

    # --- STAGE 1: Minimize unprotected guests ---
    s1_budget = _stage_budget(0.30)
    if not isinstance(obj1_expr, int):
        model.minimize(obj1_expr)
    st1, st1_name, solver1 = _solve_cp_stage(model, s1_budget, num_workers, len(guests))
    stage_statuses["stage1"] = st1_name

    if st1 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        if st1 == cp_model.INFEASIBLE:
            diagnostics.append("Cold Wave incident problem is infeasible under current physical constraints.")
        else:
            diagnostics.append(
                f"Stage 1 (protection minimization) exited with status '{st1_name}' before finding a feasible plan."
            )
        return ColdWaveSolverOutput(
            solver_status=st1_name,
            is_optimal_proven=False,
            stage_statuses=stage_statuses,
            assignment_map=None,
            unprotected_count=None,
            requires_warm_unprotected_count=None,
            cold_sensitive_unprotected_count=None,
            pin_override_count=None,
            weighted_movement_cost=None,
            comfort_objective_value=None,
            overridden_pins=[],
            solve_duration_ms=elapsed_ms,
            diagnostics=diagnostics,
        )

    stage1_map = _extract_assignments(solver1, x, guests, avail_table_ids)
    if st1 == cp_model.FEASIBLE:
        diagnostics.append(
            "Stage 1 returned FEASIBLE (unproven optimum); stopping downstream stages to avoid locking an unproven bound."
        )
        return _finalize_witness(stage1_map, "FEASIBLE", False, None)

    best_obj1 = 0 if isinstance(obj1_expr, int) else int(round(solver1.objective_value))
    if not isinstance(obj1_expr, int):
        model.add(obj1_expr <= best_obj1)

    # --- STAGE 2: Minimize necessary pin overrides ---
    s2_budget = _stage_budget(0.20)
    if isinstance(obj2_expr, int):
        stage_statuses["stage2"] = "OPTIMAL"
        stage2_map = stage1_map
    else:
        _seed_stage_hints(stage1_map)
        model.minimize(obj2_expr)
        st2, st2_name, solver2 = _solve_cp_stage(model, s2_budget, num_workers, len(guests))
        stage_statuses["stage2"] = st2_name
        if st2 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            diagnostics.append(
                f"Stage 2 (pin-override minimization) exited with '{st2_name}'; returning Stage 1 optimal witness."
            )
            return _finalize_witness(stage1_map, "FEASIBLE", False, None)
        stage2_map = _extract_assignments(solver2, x, guests, avail_table_ids)
        if st2 == cp_model.FEASIBLE:
            diagnostics.append(
                "Stage 2 returned FEASIBLE (unproven optimum); stopping before Stage 3."
            )
            return _finalize_witness(stage2_map, "FEASIBLE", False, None)
        best_obj2 = int(round(solver2.objective_value))
        model.add(obj2_expr <= best_obj2)

    # --- STAGE 3: Minimize weighted guest movement ---
    s3_budget = _stage_budget(0.30)
    if isinstance(obj3_expr, int):
        stage_statuses["stage3"] = "OPTIMAL"
        stage3_map = stage2_map
    else:
        _seed_stage_hints(stage2_map)
        model.minimize(obj3_expr)
        st3, st3_name, solver3 = _solve_cp_stage(model, s3_budget, num_workers, len(guests))
        stage_statuses["stage3"] = st3_name
        if st3 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            diagnostics.append(
                f"Stage 3 (movement minimization) exited with '{st3_name}'; returning Stage 2 optimal witness."
            )
            return _finalize_witness(stage2_map, "FEASIBLE", False, None)
        stage3_map = _extract_assignments(solver3, x, guests, avail_table_ids)
        if st3 == cp_model.FEASIBLE:
            diagnostics.append(
                "Stage 3 returned FEASIBLE (unproven optimum); stopping before Stage 4."
            )
            return _finalize_witness(stage3_map, "FEASIBLE", False, None)
        best_obj3 = int(round(solver3.objective_value))
        model.add(obj3_expr <= best_obj3)

    # --- STAGE 4: Optimize remaining soft comfort & family preferences ---
    remaining_budget = max(0.005, time_limit_seconds - (time.perf_counter() - t0))
    if isinstance(obj4_expr, int):
        stage_statuses["stage4"] = "OPTIMAL"
        diagnostics.append(
            f"Lexicographic bounds proven: obj1={best_obj1}, pin_overrides={0 if isinstance(obj2_expr, int) else best_obj2}."
        )
        return _finalize_witness(stage3_map, "OPTIMAL", True, 0.0)

    _seed_stage_hints(stage3_map)
    model.maximize(obj4_expr)
    st4, st4_name, solver4 = _solve_cp_stage(model, remaining_budget, num_workers, len(guests))
    stage_statuses["stage4"] = st4_name

    if st4 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        diagnostics.append(
            f"Stage 4 (comfort optimization) exited with '{st4_name}'; returning Stage 3 optimal witness."
        )
        return _finalize_witness(stage3_map, "FEASIBLE", False, None)

    stage4_map = _extract_assignments(solver4, x, guests, avail_table_ids)
    comfort_val = float(solver4.objective_value)
    if st4 == cp_model.FEASIBLE:
        diagnostics.append(
            "Stage 4 returned FEASIBLE (comfort optimum unproven); hard/protection/pin/movement bounds respected."
        )
        return _finalize_witness(stage4_map, "FEASIBLE", False, comfort_val)

    return _finalize_witness(stage4_map, "OPTIMAL", True, comfort_val)

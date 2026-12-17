"""Modular OR-Tools CP-SAT seating optimization engine."""

from __future__ import annotations

import time
from collections import defaultdict
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from ortools.sat.python import cp_model

from app.core.weights import DEFAULT_WEIGHTS, ObjectiveWeights
from app.models.domain import Guest, Table, Venue, ZoneType
from app.optimizer.warm_start import build_warm_start_hints


@dataclass
class SolverOutput:
    """Raw output from the CP-SAT optimization run."""

    solver_status: str
    assignment_map: Optional[Dict[str, str]]
    objective_value: Optional[float]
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

    model = cp_model.CpModel()
    table_ids = [t.table_id for t in venue.tables]
    default_wc = venue.default_max_wheelchairs_per_accessible_table

    # Decision variables x[(guest_id, table_id)] in {0, 1}
    x: Dict[Tuple[str, str], cp_model.IntVar] = {}
    for g in guests:
        for t in venue.tables:
            x[(g.guest_id, t.table_id)] = model.new_bool_var(f"x_{g.guest_id}_{t.table_id}")

    # Greedy warm-start hints
    hints = build_warm_start_hints(venue, guests, guest_map, table_map, incompat_pairs, weights)
    for g in guests:
        hint_tid = hints.get(g.guest_id)
        if hint_tid is not None:
            for tid in table_ids:
                model.add_hint(x[(g.guest_id, tid)], 1 if tid == hint_tid else 0)

    # Hard constraint 1: Each guest assigned to exactly one table
    for g in guests:
        model.add_exactly_one([x[(g.guest_id, tid)] for tid in table_ids])

    # Hard constraint 2: Physical table capacity
    for tbl in venue.tables:
        model.add(sum(x[(g.guest_id, tbl.table_id)] for g in guests) <= tbl.capacity)

    # Hard constraint 3: Wheelchair accessibility & per-table limit
    wc_guests = [g for g in guests if g.wheelchair_required]
    for g in wc_guests:
        for tbl in venue.tables:
            if not tbl.wheelchair_accessible:
                model.add(x[(g.guest_id, tbl.table_id)] == 0)

    for tbl in venue.tables:
        if tbl.wheelchair_accessible and wc_guests:
            max_wc = tbl.effective_max_wheelchairs(default_wc)
            model.add(sum(x[(g.guest_id, tbl.table_id)] for g in wc_guests) <= max_wc)

    # Hard constraint 4: Incompatible guest pairs must not share a table
    for u, v in incompat_pairs:
        for tid in table_ids:
            model.add(x[(u, tid)] + x[(v, tid)] <= 1)

    # Hard constraint 5: Explicit pinned table
    for g in guests:
        pin = g.preferences.pinned_table_id
        if pin is not None:
            model.add(x[(g.guest_id, pin)] == 1)

    # Weighted soft preference objective
    obj_terms: List[cp_model.LinearExpr] = []

    for g in guests:
        for tbl in venue.tables:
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
                obj_terms.append(w * x[(g.guest_id, tbl.table_id)])

    # Family / companion grouping soft preference
    fam_groups: Dict[str, List[Guest]] = defaultdict(list)
    for g in guests:
        if g.family_group_id and g.preferences.prefer_with_family:
            fam_groups[g.family_group_id].append(g)

    for fid, members in fam_groups.items():
        if len(members) <= 1:
            continue
        member_ids = [m.guest_id for m in members]
        intact_vars: List[cp_model.IntVar] = []
        for tbl in venue.tables:
            if len(member_ids) <= tbl.capacity:
                z = model.new_bool_var(f"fam_intact_{fid}_{tbl.table_id}")
                for mid in member_ids:
                    model.add(z <= x[(mid, tbl.table_id)])
                model.add(sum(x[(mid, tbl.table_id)] for mid in member_ids) - len(member_ids) + 1 <= z)
                intact_vars.append(z)
        if intact_vars:
            obj_terms.append(weights.family_cohesion_bonus * sum(intact_vars))

        # Pairwise cohesion fallback bonus when a large family exceeds single-table capacity
        if len(member_ids) <= 8:
            for i in range(len(member_ids)):
                for j in range(i + 1, len(member_ids)):
                    u, v = member_ids[i], member_ids[j]
                    for tid in table_ids:
                        p_uv = model.new_bool_var(f"fam_pair_{u}_{v}_{tid}")
                        model.add(p_uv <= x[(u, tid)])
                        model.add(p_uv <= x[(v, tid)])
                        model.add(x[(u, tid)] + x[(v, tid)] - 1 <= p_uv)
                        obj_terms.append(weights.family_pair_bonus * p_uv)

    if obj_terms:
        model.maximize(sum(obj_terms))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_seconds
    solver.parameters.num_workers = num_workers

    status = solver.solve(model)
    status_name = solver.status_name(status)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        assignment_map: Dict[str, str] = {}
        for g in guests:
            for tid in table_ids:
                if solver.value(x[(g.guest_id, tid)]) == 1:
                    assignment_map[g.guest_id] = tid
                    break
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

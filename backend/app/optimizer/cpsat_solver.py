"""Modular OR-Tools CP-SAT seating optimization and minimal-perturbation engine."""

from __future__ import annotations

import time
from collections import defaultdict
from dataclasses import dataclass
from typing import Dict, List, Optional, Set, Tuple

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

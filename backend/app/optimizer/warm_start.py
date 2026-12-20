"""Fast greedy warm-start hint generator for CP-SAT."""

from __future__ import annotations

from collections import defaultdict
from typing import Dict, List, Optional, Set, Tuple

from app.core.weights import DEFAULT_WEIGHTS, ObjectiveWeights
from app.models.domain import Guest, Table, Venue, ZoneType


def build_warm_start_hints(
    venue: Venue,
    guests: List[Guest],
    guest_map: Dict[str, Guest],
    table_map: Dict[str, Table],
    incompat_pairs: List[Tuple[str, str]],
    weights: ObjectiveWeights = DEFAULT_WEIGHTS,
    preferred_existing_assignments: Optional[Dict[str, str]] = None,
    excluded_table_ids: Optional[Set[str]] = None,
) -> Dict[str, str]:
    """
    Build a fast greedy seating hint dictionary (guest_id -> table_id).

    When preferred_existing_assignments is provided, existing guests are hinted at
    their prior tables first (whenever valid under hard constraints), and only
    newly added or displaced guests are placed greedily into remaining space.
    """
    occ: Dict[str, int] = {t.table_id: 0 for t in venue.tables}
    wc_occ: Dict[str, int] = {t.table_id: 0 for t in venue.tables}
    at_table: Dict[str, Set[str]] = {t.table_id: set() for t in venue.tables}
    hints: Dict[str, str] = {}

    incompat_adj: Dict[str, Set[str]] = {g.guest_id: set() for g in guests}
    for u, v in incompat_pairs:
        incompat_adj[u].add(v)
        incompat_adj[v].add(u)

    default_wc = venue.default_max_wheelchairs_per_accessible_table
    excluded = excluded_table_ids or set()

    # 1. Place explicitly pinned guests first
    for g in guests:
        pin = g.preferences.pinned_table_id
        if pin is not None and pin in table_map and pin not in excluded:
            hints[g.guest_id] = pin
            occ[pin] += 1
            if g.wheelchair_required:
                wc_occ[pin] += 1
            at_table[pin].add(g.guest_id)

    # 1b. Seed valid previous assignments for non-pinned existing guests
    if preferred_existing_assignments:
        for g in guests:
            if g.guest_id in hints:
                continue
            prev_tid = preferred_existing_assignments.get(g.guest_id)
            if prev_tid is None or prev_tid not in table_map or prev_tid in excluded:
                continue
            tbl = table_map[prev_tid]
            if occ[prev_tid] >= tbl.capacity:
                continue
            if g.wheelchair_required and (
                not tbl.wheelchair_accessible
                or wc_occ[prev_tid] >= tbl.effective_max_wheelchairs(default_wc)
            ):
                continue
            if any(other in incompat_adj[g.guest_id] for other in at_table[prev_tid]):
                continue
            hints[g.guest_id] = prev_tid
            occ[prev_tid] += 1
            if g.wheelchair_required:
                wc_occ[prev_tid] += 1
            at_table[prev_tid].add(g.guest_id)

    # 2. Group remaining guests by family pod (tightest constraints first)
    pods: Dict[str, List[Guest]] = defaultdict(list)
    solo_counter = 0
    for g in guests:
        if g.guest_id in hints:
            continue
        if g.family_group_id and g.preferences.prefer_with_family:
            pods[g.family_group_id].append(g)
        else:
            pods[f"__solo_{solo_counter}"] = [g]
            solo_counter += 1

    ordered_pods = sorted(
        pods.values(),
        key=lambda pod: (
            -sum(1 for m in pod if m.wheelchair_required),
            -sum(1 for m in pod if m.elderly),
            -sum(1 for m in pod if m.vip),
            -len(pod),
        ),
    )

    def _guest_score(g: Guest, tbl: Table) -> int:
        s = 0
        if g.elderly:
            if tbl.is_warm_sheltered():
                s += weights.elderly_warm_sheltered_bonus
            elif tbl.draught_exposed or tbl.zone == ZoneType.COLD_DRAUGHT:
                s += weights.elderly_draught_penalty
        if g.vip and tbl.zone in (ZoneType.VIP_STAGE, ZoneType.WARM_HEATED):
            s += weights.vip_preferred_zone_bonus
        if g.preferences.preferred_zones and tbl.zone in g.preferences.preferred_zones:
            s += weights.preferred_zone_match_bonus
        if g.preferences.prefer_warm_seating and tbl.is_warm_sheltered():
            s += weights.warm_preference_bonus
        if g.preferences.prefer_quiet_zone and tbl.zone != ZoneType.VIP_STAGE:
            s += weights.quiet_zone_bonus
        return s

    def _can_seat_guest(g: Guest, tbl: Table) -> bool:
        if tbl.table_id in excluded:
            return False
        if occ[tbl.table_id] >= tbl.capacity:
            return False
        if g.wheelchair_required:
            if not tbl.wheelchair_accessible:
                return False
            if wc_occ[tbl.table_id] >= tbl.effective_max_wheelchairs(default_wc):
                return False
        if any(other in incompat_adj[g.guest_id] for other in at_table[tbl.table_id]):
            return False
        return True

    for pod in ordered_pods:
        need_wc = sum(1 for m in pod if m.wheelchair_required)
        # Check if pod itself has internal incompatibilities
        pod_ids = {m.guest_id for m in pod}
        has_internal_conflict = any(
            bool(incompat_adj[m.guest_id] & pod_ids) for m in pod
        )

        best_tid = None
        if not has_internal_conflict:
            best_score = -(10**9)
            for tbl in venue.tables:
                if tbl.table_id in excluded:
                    continue
                if occ[tbl.table_id] + len(pod) > tbl.capacity:
                    continue
                if need_wc > 0:
                    if not tbl.wheelchair_accessible:
                        continue
                    if wc_occ[tbl.table_id] + need_wc > tbl.effective_max_wheelchairs(default_wc):
                        continue
                if any(
                    any(other in incompat_adj[m.guest_id] for other in at_table[tbl.table_id])
                    for m in pod
                ):
                    continue
                score = sum(_guest_score(m, tbl) for m in pod) + (
                    weights.family_cohesion_bonus if len(pod) > 1 else 0
                )
                if score > best_score:
                    best_score = score
                    best_tid = tbl.table_id

        if best_tid is not None:
            for m in pod:
                hints[m.guest_id] = best_tid
                occ[best_tid] += 1
                if m.wheelchair_required:
                    wc_occ[best_tid] += 1
                at_table[best_tid].add(m.guest_id)
        else:
            for m in pod:
                best_single_tid = None
                best_single_score = -(10**9)
                for tbl in venue.tables:
                    if not _can_seat_guest(m, tbl):
                        continue
                    sc = _guest_score(m, tbl)
                    if sc > best_single_score:
                        best_single_score = sc
                        best_single_tid = tbl.table_id
                if best_single_tid is not None:
                    hints[m.guest_id] = best_single_tid
                    occ[best_single_tid] += 1
                    if m.wheelchair_required:
                        wc_occ[best_single_tid] += 1
                    at_table[best_single_tid].add(m.guest_id)

    return hints

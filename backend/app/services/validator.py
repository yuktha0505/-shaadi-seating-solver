"""
Independent seating-plan validator.

Intentionally has ZERO imports from app.optimizer so validation is strictly
decoupled from CP-SAT solver assumptions.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Dict, List, Set, Tuple

from app.models.domain import (
    Guest,
    HardViolation,
    MovementReport,
    PlanValidationReport,
    PreferenceViolation,
    SeatingAssignment,
    SeatingPlan,
    Table,
    TableSummary,
    ValidationStatus,
    Venue,
    ZoneType,
    validate_cross_references,
)
from app.core.weights import DEFAULT_WEIGHTS, ObjectiveWeights


def build_table_summaries(
    venue: Venue,
    guest_map: Dict[str, Guest],
    assignment_map: Dict[str, str],
) -> List[TableSummary]:
    """Build deterministic per-table occupancy and demographic summaries."""
    table_guests: Dict[str, List[str]] = defaultdict(list)
    for gid, tid in assignment_map.items():
        table_guests[tid].append(gid)

    summaries: List[TableSummary] = []
    for tbl in venue.tables:
        gids = sorted(table_guests.get(tbl.table_id, []))
        wc_cnt = sum(1 for gid in gids if gid in guest_map and guest_map[gid].wheelchair_required)
        eld_cnt = sum(1 for gid in gids if gid in guest_map and guest_map[gid].elderly)
        vip_cnt = sum(1 for gid in gids if gid in guest_map and guest_map[gid].vip)
        summaries.append(
            TableSummary(
                table_id=tbl.table_id,
                label=tbl.label,
                zone=tbl.zone,
                capacity=tbl.capacity,
                assigned_count=len(gids),
                wheelchair_count=wc_cnt,
                max_wheelchairs=tbl.effective_max_wheelchairs(
                    venue.default_max_wheelchairs_per_accessible_table
                ),
                elderly_count=eld_cnt,
                vip_count=vip_cnt,
                guest_ids=gids,
            )
        )
    return summaries


def validate_seating_plan(
    venue: Venue,
    guests: List[Guest],
    guest_table_map: Dict[str, str],
    weights: ObjectiveWeights = DEFAULT_WEIGHTS,
) -> PlanValidationReport:
    """
    Independently verify every hard constraint and audit soft preferences.

    Never relaxes physical table capacity or wheelchair accessibility.
    """
    guest_map, table_map, incompat_pairs = validate_cross_references(venue, guests)
    hard_violations: List[HardViolation] = []
    pref_violations: List[PreferenceViolation] = []

    # 1. Coverage check: every guest assigned to an existing table
    assigned_guest_ids = set(guest_table_map.keys())
    expected_guest_ids = set(guest_map.keys())

    missing_guests = sorted(expected_guest_ids - assigned_guest_ids)
    if missing_guests:
        hard_violations.append(
            HardViolation(
                code="UNASSIGNED_GUESTS",
                message=f"{len(missing_guests)} guest(s) have no table assignment.",
                guest_ids=missing_guests,
            )
        )

    unknown_guests = sorted(assigned_guest_ids - expected_guest_ids)
    if unknown_guests:
        hard_violations.append(
            HardViolation(
                code="UNKNOWN_GUESTS_IN_PLAN",
                message=f"Plan contains unknown guest_id(s): {unknown_guests}.",
                guest_ids=unknown_guests,
            )
        )

    by_table: Dict[str, List[str]] = defaultdict(list)
    for gid, tid in guest_table_map.items():
        if tid not in table_map:
            hard_violations.append(
                HardViolation(
                    code="UNKNOWN_TABLE_IN_PLAN",
                    message=f"Guest '{gid}' assigned to non-existent table '{tid}'.",
                    guest_ids=[gid],
                    table_id=tid,
                )
            )
            continue
        if gid in guest_map:
            by_table[tid].append(gid)

    # 2. Physical capacity & wheelchair constraints per table
    for tbl in venue.tables:
        seated_ids = by_table.get(tbl.table_id, [])
        if len(seated_ids) > tbl.capacity:
            hard_violations.append(
                HardViolation(
                    code="TABLE_CAPACITY_EXCEEDED",
                    message=(
                        f"Table '{tbl.table_id}' has {len(seated_ids)} guests, "
                        f"exceeding physical capacity {tbl.capacity}."
                    ),
                    guest_ids=sorted(seated_ids),
                    table_id=tbl.table_id,
                )
            )

        wc_ids = [gid for gid in seated_ids if guest_map[gid].wheelchair_required]
        max_wc = tbl.effective_max_wheelchairs(venue.default_max_wheelchairs_per_accessible_table)
        if wc_ids and not tbl.wheelchair_accessible:
            hard_violations.append(
                HardViolation(
                    code="WHEELCHAIR_AT_INACCESSIBLE_TABLE",
                    message=(
                        f"Wheelchair guest(s) {wc_ids} assigned to non-accessible table '{tbl.table_id}'."
                    ),
                    guest_ids=sorted(wc_ids),
                    table_id=tbl.table_id,
                )
            )
        elif len(wc_ids) > max_wc:
            hard_violations.append(
                HardViolation(
                    code="WHEELCHAIR_TABLE_LIMIT_EXCEEDED",
                    message=(
                        f"Table '{tbl.table_id}' has {len(wc_ids)} wheelchair guests, "
                        f"exceeding accessibility limit {max_wc}."
                    ),
                    guest_ids=sorted(wc_ids),
                    table_id=tbl.table_id,
                )
            )

    # 3. Incompatible pairs
    for u, v in incompat_pairs:
        tu = guest_table_map.get(u)
        tv = guest_table_map.get(v)
        if tu is not None and tu == tv:
            hard_violations.append(
                HardViolation(
                    code="INCOMPATIBLE_PAIR_TOGETHER",
                    message=f"Incompatible guests '{u}' and '{v}' seated together at table '{tu}'.",
                    guest_ids=[u, v],
                    table_id=tu,
                )
            )

    # 4. Pinned table constraint
    for gid, guest in guest_map.items():
        pinned = guest.preferences.pinned_table_id
        assigned = guest_table_map.get(gid)
        if pinned is not None and assigned is not None and assigned != pinned:
            hard_violations.append(
                HardViolation(
                    code="PINNED_TABLE_VIOLATED",
                    message=f"Guest '{gid}' is pinned to '{pinned}' but assigned to '{assigned}'.",
                    guest_ids=[gid],
                    table_id=assigned,
                )
            )

    # 5. Soft preference audit (evaluated on valid table assignments)
    for gid, guest in guest_map.items():
        tid = guest_table_map.get(gid)
        if tid is None or tid not in table_map:
            continue
        tbl = table_map[tid]

        if guest.elderly:
            if tbl.draught_exposed or tbl.zone == ZoneType.COLD_DRAUGHT:
                pref_violations.append(
                    PreferenceViolation(
                        code="ELDERLY_IN_DRAUGHT_ZONE",
                        message=f"Elderly guest '{gid}' placed at draught-exposed table '{tid}'.",
                        penalty_weight=float(abs(weights.elderly_draught_penalty)),
                        guest_ids=[gid],
                        table_id=tid,
                    )
                )
            elif not tbl.is_warm_sheltered():
                pref_violations.append(
                    PreferenceViolation(
                        code="ELDERLY_NOT_IN_WARM_SHELTER",
                        message=f"Elderly guest '{gid}' seated in non-heated table '{tid}' ({tbl.zone.value}).",
                        penalty_weight=float(weights.elderly_warm_sheltered_bonus),
                        guest_ids=[gid],
                        table_id=tid,
                    )
                )

        if guest.vip and tbl.zone not in (ZoneType.VIP_STAGE, ZoneType.WARM_HEATED):
            pref_violations.append(
                PreferenceViolation(
                    code="VIP_OUTSIDE_PREFERRED_ZONE",
                    message=f"VIP guest '{gid}' seated in '{tbl.zone.value}' at table '{tid}'.",
                    penalty_weight=float(weights.vip_preferred_zone_bonus),
                    guest_ids=[gid],
                    table_id=tid,
                )
            )

        if guest.preferences.preferred_zones and tbl.zone not in guest.preferences.preferred_zones:
            pref_violations.append(
                PreferenceViolation(
                    code="PREFERRED_ZONE_UNMET",
                    message=f"Guest '{gid}' preferred {[z.value for z in guest.preferences.preferred_zones]}, got '{tbl.zone.value}'.",
                    penalty_weight=float(weights.preferred_zone_match_bonus),
                    guest_ids=[gid],
                    table_id=tid,
                )
            )

        if guest.preferences.prefer_warm_seating and not tbl.is_warm_sheltered():
            pref_violations.append(
                PreferenceViolation(
                    code="WARM_SEATING_PREFERENCE_UNMET",
                    message=f"Guest '{gid}' requested warm seating, got '{tid}' ({tbl.zone.value}).",
                    penalty_weight=float(weights.warm_preference_bonus),
                    guest_ids=[gid],
                    table_id=tid,
                )
            )

    # 6. Family group cohesion audit
    fam_members: Dict[str, List[str]] = defaultdict(list)
    for gid, guest in guest_map.items():
        if guest.family_group_id and guest.preferences.prefer_with_family:
            fam_members[guest.family_group_id].append(gid)

    for fid, gids in fam_members.items():
        if len(gids) <= 1:
            continue
        assigned_tables: Set[str] = {
            guest_table_map[gid] for gid in gids if gid in guest_table_map and guest_table_map[gid] in table_map
        }
        if len(assigned_tables) > 1:
            pref_violations.append(
                PreferenceViolation(
                    code="FAMILY_GROUP_SPLIT",
                    message=f"Family group '{fid}' ({len(gids)} guests) split across tables {sorted(assigned_tables)}.",
                    penalty_weight=float(weights.family_cohesion_bonus),
                    guest_ids=sorted(gids),
                )
            )

    is_hard_valid = len(hard_violations) == 0
    if not is_hard_valid:
        status = ValidationStatus.INVALID_HARD_CONSTRAINTS
    elif pref_violations:
        status = ValidationStatus.VALID_WITH_SOFT_VIOLATIONS
    else:
        status = ValidationStatus.VALID

    return PlanValidationReport(
        status=status,
        is_hard_valid=is_hard_valid,
        hard_violation_count=len(hard_violations),
        soft_violation_count=len(pref_violations),
        hard_violations=hard_violations,
        preference_violations=pref_violations,
        total_guests_checked=len(guest_map),
        total_tables_used=len(by_table),
    )


def build_seating_plan_from_map(
    venue: Venue,
    guest_map: Dict[str, Guest],
    table_map: Dict[str, Table],
    assignment_map: Dict[str, str],
) -> SeatingPlan:
    """Construct a complete SeatingPlan with rationales and per-table summaries."""
    assignments: List[SeatingAssignment] = []
    for gid in sorted(guest_map.keys()):
        guest = guest_map[gid]
        tid = assignment_map[gid]
        tbl = table_map[tid]
        rationale: List[str] = []
        if guest.wheelchair_required and tbl.wheelchair_accessible:
            rationale.append("wheelchair_accessible")
        if guest.elderly and tbl.is_warm_sheltered():
            rationale.append("warm_sheltered_for_elderly")
        if guest.vip and tbl.zone in (ZoneType.VIP_STAGE, ZoneType.WARM_HEATED):
            rationale.append("vip_zone_match")
        if guest.preferences.pinned_table_id == tid:
            rationale.append("pinned_table")
        if guest.family_group_id:
            rationale.append(f"family:{guest.family_group_id}")
        assignments.append(
            SeatingAssignment(
                guest_id=gid,
                guest_name=guest.name,
                table_id=tid,
                table_label=tbl.label,
                zone=tbl.zone,
                rationale=rationale,
            )
        )

    summaries = build_table_summaries(venue, guest_map, assignment_map)
    return SeatingPlan(
        venue_id=venue.venue_id,
        assignments=assignments,
        table_summaries=summaries,
    )


def validate_reoptimization_invariants(
    venue: Venue,
    previous_guests: List[Guest],
    new_guests: List[Guest],
    previous_assignments: Dict[str, str],
    new_assignments: Dict[str, str],
    added_ids: Set[str],
    cancelled_ids: Set[str],
    movement_report: MovementReport,
    weights: ObjectiveWeights = DEFAULT_WEIGHTS,
) -> PlanValidationReport:
    """
    Independently validate all hard seating constraints PLUS RSVP reoptimization invariants:
      - No cancelled guest remains in new_assignments.
      - Every newly added guest is assigned.
      - Every active guest has exactly one valid table assignment.
      - MovementReport existing_guests_moved matches actual assignment deltas.
    """
    report = validate_seating_plan(venue, new_guests, new_assignments, weights=weights)
    extra_hard: List[HardViolation] = list(report.hard_violations)

    still_assigned_cancelled = sorted(cid for cid in cancelled_ids if cid in new_assignments)
    if still_assigned_cancelled:
        extra_hard.append(
            HardViolation(
                code="CANCELLED_GUEST_STILL_ASSIGNED",
                message=f"Cancelled guest(s) still present in new plan: {still_assigned_cancelled}.",
                guest_ids=still_assigned_cancelled,
            )
        )

    missing_added = sorted(aid for aid in added_ids if aid not in new_assignments)
    if missing_added:
        extra_hard.append(
            HardViolation(
                code="NEW_GUEST_UNASSIGNED",
                message=f"Newly added guest(s) missing from new plan: {missing_added}.",
                guest_ids=missing_added,
            )
        )

    expected_moved = sum(
        1
        for g in new_guests
        if g.guest_id not in added_ids
        and g.guest_id in previous_assignments
        and g.guest_id in new_assignments
        and previous_assignments[g.guest_id] != new_assignments[g.guest_id]
    )
    if movement_report.existing_guests_moved != expected_moved:
        extra_hard.append(
            HardViolation(
                code="MOVEMENT_COUNT_MISMATCH",
                message=(
                    f"MovementReport reported {movement_report.existing_guests_moved} moved, "
                    f"actual is {expected_moved}."
                ),
            )
        )

    if movement_report.active_guests_before != len(previous_guests) or movement_report.active_guests_after != len(
        new_guests
    ):
        extra_hard.append(
            HardViolation(
                code="ACTIVE_GUEST_COUNT_MISMATCH",
                message="MovementReport active guest counts do not match before/after guest lists.",
            )
        )

    if len(extra_hard) == report.hard_violation_count:
        return report

    return PlanValidationReport(
        status=ValidationStatus.INVALID_HARD_CONSTRAINTS,
        is_hard_valid=False,
        hard_violation_count=len(extra_hard),
        soft_violation_count=report.soft_violation_count,
        hard_violations=extra_hard,
        preference_violations=report.preference_violations,
        total_guests_checked=report.total_guests_checked,
        total_tables_used=report.total_tables_used,
    )

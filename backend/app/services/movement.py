"""Evidence-based movement analysis between seating plan versions."""

from __future__ import annotations

from collections import defaultdict
from typing import Dict, List, Set, Tuple

from app.models.domain import (
    Guest,
    GuestMovementRecord,
    MovementReport,
    Table,
    Venue,
    ZoneType,
)


def _table_satisfies_updated_preference(guest: Guest, tbl: Table) -> bool:
    if guest.preferences.prefer_warm_seating and tbl.is_warm_sheltered():
        return True
    if guest.elderly and tbl.is_warm_sheltered():
        return True
    if guest.preferences.preferred_zones and tbl.zone in guest.preferences.preferred_zones:
        return True
    if guest.preferences.prefer_quiet_zone and tbl.zone != ZoneType.VIP_STAGE:
        return True
    return False


def _attribute_movement_reason(
    guest: Guest,
    prev_tid: str,
    new_tid: str,
    table_map: Dict[str, Table],
    new_table_guests: Dict[str, List[str]],
    incompat_adj: Dict[str, Set[str]],
    added_ids: Set[str],
    updated_ids: Set[str],
    guest_map: Dict[str, Guest],
    default_max_wc: int,
) -> str:
    """
    Determine movement reason strictly from observable constraints.
    Falls back to 'optimization_tradeoff' whenever not uniquely attributable.
    """
    if guest.preferences.pinned_table_id == new_tid:
        return "pinned_table_requirement"

    prev_tbl = table_map[prev_tid]
    new_tbl = table_map[new_tid]

    if guest.wheelchair_required:
        if not prev_tbl.wheelchair_accessible:
            return "wheelchair_accessibility_requirement"
        prev_wc_others = sum(
            1
            for gid in new_table_guests.get(prev_tid, [])
            if gid != guest.guest_id and guest_map[gid].wheelchair_required
        )
        if prev_wc_others >= prev_tbl.effective_max_wheelchairs(default_max_wc):
            return "wheelchair_accessibility_requirement"

    # Check if someone currently at prev_tid is incompatible with this guest
    prev_occupants = set(new_table_guests.get(prev_tid, []))
    if incompat_adj.get(guest.guest_id, set()) & prev_occupants:
        return "incompatible_guest_conflict"

    if guest.guest_id in updated_ids:
        if _table_satisfies_updated_preference(guest, new_tbl) and not _table_satisfies_updated_preference(
            guest, prev_tbl
        ):
            return "guest_requirements_updated"

    # Check if previous table is full in the new plan due to added or pinned arrivals
    occupants_prev = new_table_guests.get(prev_tid, [])
    if len(occupants_prev) >= prev_tbl.capacity and any(
        gid in added_ids or guest_map[gid].preferences.pinned_table_id == prev_tid
        for gid in occupants_prev
    ):
        return "table_capacity_rebalancing"

    return "optimization_tradeoff"


def build_movement_report(
    venue: Venue,
    previous_guests: List[Guest],
    new_guests: List[Guest],
    previous_assignments: Dict[str, str],
    new_assignments: Dict[str, str],
    added_ids: Set[str],
    cancelled_ids: Set[str],
    updated_ids: Set[str],
    incompat_pairs: List[Tuple[str, str]],
) -> MovementReport:
    """Build structured movement summary comparing previous and new seating assignments."""
    prev_guest_map = {g.guest_id: g for g in previous_guests}
    new_guest_map = {g.guest_id: g for g in new_guests}
    table_map = {t.table_id: t for t in venue.tables}
    default_wc = venue.default_max_wheelchairs_per_accessible_table

    new_table_guests: Dict[str, List[str]] = defaultdict(list)
    for gid, tid in new_assignments.items():
        new_table_guests[tid].append(gid)

    incompat_adj: Dict[str, Set[str]] = defaultdict(set)
    for u, v in incompat_pairs:
        incompat_adj[u].add(v)
        incompat_adj[v].add(u)

    movements: List[GuestMovementRecord] = []
    affected_tables: Set[str] = set()
    existing_moved = 0

    # 1. Cancelled guests
    for cid in sorted(cancelled_ids):
        prev_tid = previous_assignments.get(cid)
        if prev_tid is not None:
            affected_tables.add(prev_tid)
        movements.append(
            GuestMovementRecord(
                guest_id=cid,
                guest_name=prev_guest_map[cid].name if cid in prev_guest_map else cid,
                previous_table_id=prev_tid,
                new_table_id=None,
                is_newly_added=False,
                is_cancelled=True,
                moved=False,
                reason="cancelled_rsvp",
            )
        )

    # 2. Active guests (continuing + newly added)
    for gid in sorted(new_guest_map.keys()):
        guest = new_guest_map[gid]
        new_tid = new_assignments.get(gid)
        if gid in added_ids:
            if new_tid is not None:
                affected_tables.add(new_tid)
            movements.append(
                GuestMovementRecord(
                    guest_id=gid,
                    guest_name=guest.name,
                    previous_table_id=None,
                    new_table_id=new_tid,
                    is_newly_added=True,
                    is_cancelled=False,
                    moved=False,
                    reason="newly_added_guest",
                )
            )
            continue

        prev_tid = previous_assignments.get(gid)
        if prev_tid is not None and new_tid is not None and prev_tid != new_tid:
            existing_moved += 1
            affected_tables.add(prev_tid)
            affected_tables.add(new_tid)
            reason = _attribute_movement_reason(
                guest=guest,
                prev_tid=prev_tid,
                new_tid=new_tid,
                table_map=table_map,
                new_table_guests=new_table_guests,
                incompat_adj=incompat_adj,
                added_ids=added_ids,
                updated_ids=updated_ids,
                guest_map=new_guest_map,
                default_max_wc=default_wc,
            )
            movements.append(
                GuestMovementRecord(
                    guest_id=gid,
                    guest_name=guest.name,
                    previous_table_id=prev_tid,
                    new_table_id=new_tid,
                    is_newly_added=False,
                    is_cancelled=False,
                    moved=True,
                    reason=reason,
                )
            )
        else:
            movements.append(
                GuestMovementRecord(
                    guest_id=gid,
                    guest_name=guest.name,
                    previous_table_id=prev_tid,
                    new_table_id=new_tid,
                    is_newly_added=False,
                    is_cancelled=False,
                    moved=False,
                    reason="unchanged",
                )
            )

    sorted_affected = sorted(affected_tables)
    return MovementReport(
        active_guests_before=len(previous_guests),
        active_guests_after=len(new_guests),
        added_count=len(added_ids),
        cancelled_count=len(cancelled_ids),
        updated_count=len(updated_ids),
        existing_guests_moved=existing_moved,
        tables_affected_count=len(sorted_affected),
        affected_table_ids=sorted_affected,
        guest_movements=movements,
    )

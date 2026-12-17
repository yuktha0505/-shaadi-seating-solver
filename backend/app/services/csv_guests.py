"""CSV guest parsing, validation, and seating-plan CSV/JSON serialization."""

from __future__ import annotations

import csv
import io
import json
from typing import Dict, List, Set, Tuple

from pydantic import ValidationError

from app.models.domain import Guest, SeatingPreference, StoredSeatingPlan, ZoneType


_TRUE_VALUES = {"true", "1", "yes", "y"}
_FALSE_VALUES = {"false", "0", "no", "n", ""}


def _parse_bool(raw: str, field_name: str, row_num: int) -> bool:
    norm = raw.strip().lower()
    if norm in _TRUE_VALUES:
        return True
    if norm in _FALSE_VALUES:
        return False
    raise ValueError(f"Row {row_num}: invalid boolean '{raw}' for column '{field_name}'.")


def _split_list(raw: str) -> List[str]:
    if not raw or not raw.strip():
        return []
    normalized = raw.replace("|", ";")
    return [part.strip() for part in normalized.split(";") if part.strip()]


def parse_guests_from_csv(raw_bytes: bytes) -> Tuple[List[Guest], List[str]]:
    """
    Parse UTF-8 guest CSV bytes into validated Guest models.

    Required columns: guest_id, name
    Optional columns: elderly, wheelchair_required, family_group_id,
      incompatible_guest_ids, vip, preferred_zones, prefer_warm_seating,
      prefer_quiet_zone, prefer_with_family, pinned_table_id
    """
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError("Uploaded CSV must be valid UTF-8 encoded text.") from exc

    if not text.strip():
        raise ValueError("CSV file is empty.")

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ValueError("CSV file is missing a header row.")

    headers = {h.strip() for h in reader.fieldnames if h}
    missing_req = {"guest_id", "name"} - headers
    if missing_req:
        raise ValueError(f"CSV missing required column(s): {sorted(missing_req)}.")

    guests: List[Guest] = []
    seen_ids: Set[str] = set()
    warnings: List[str] = []

    for row_num, raw_row in enumerate(reader, start=2):
        row = {
            (k.strip() if k else ""): (v.strip() if v is not None else "")
            for k, v in raw_row.items()
        }
        if not any(row.values()):
            continue

        gid = row.get("guest_id", "")
        if gid in seen_ids:
            raise ValueError(f"Row {row_num}: duplicate guest_id '{gid}' in CSV.")
        seen_ids.add(gid)

        raw_zones = _split_list(row.get("preferred_zones", ""))
        zones: List[ZoneType] = []
        for z in raw_zones:
            try:
                zones.append(ZoneType(z))
            except ValueError as exc:
                raise ValueError(
                    f"Row {row_num}: invalid preferred_zone '{z}'."
                ) from exc

        pref_with_fam_raw = row.get("prefer_with_family", "")
        prefer_with_family = (
            True if pref_with_fam_raw == "" else _parse_bool(pref_with_fam_raw, "prefer_with_family", row_num)
        )

        prefs = SeatingPreference(
            preferred_zones=zones,
            prefer_warm_seating=_parse_bool(row.get("prefer_warm_seating", ""), "prefer_warm_seating", row_num),
            prefer_quiet_zone=_parse_bool(row.get("prefer_quiet_zone", ""), "prefer_quiet_zone", row_num),
            prefer_with_family=prefer_with_family,
            pinned_table_id=row.get("pinned_table_id") or None,
        )

        try:
            guest = Guest(
                guest_id=gid,
                name=row.get("name", ""),
                elderly=_parse_bool(row.get("elderly", ""), "elderly", row_num),
                wheelchair_required=_parse_bool(
                    row.get("wheelchair_required", ""), "wheelchair_required", row_num
                ),
                family_group_id=row.get("family_group_id") or None,
                incompatible_guest_ids=_split_list(row.get("incompatible_guest_ids", "")),
                vip=_parse_bool(row.get("vip", ""), "vip", row_num),
                preferences=prefs,
            )
        except ValidationError as exc:
            raise ValueError(f"Row {row_num}: {exc.errors()[0]['msg']}") from exc

        guests.append(guest)

    if not guests:
        raise ValueError("CSV contains headers but zero guest rows.")

    # Cross-check incompatible IDs inside CSV guest list
    valid_ids = {g.guest_id for g in guests}
    for g in guests:
        for ic in g.incompatible_guest_ids:
            if ic not in valid_ids:
                warnings.append(
                    f"Guest '{g.guest_id}' references incompatible_guest_id '{ic}' not present in this CSV."
                )

    return guests, warnings


def export_plan_to_csv(plan: StoredSeatingPlan) -> bytes:
    """Serialize a StoredSeatingPlan into deterministic UTF-8 CSV bytes."""
    guest_map: Dict[str, Guest] = {g.guest_id: g for g in plan.active_guests}
    output = io.StringIO()
    fieldnames = [
        "plan_id",
        "version",
        "guest_id",
        "guest_name",
        "table_id",
        "table_label",
        "zone",
        "elderly",
        "wheelchair_required",
        "vip",
        "family_group_id",
        "rationale",
    ]
    writer = csv.DictWriter(output, fieldnames=fieldnames, lineterminator="\n")
    writer.writeheader()

    for asgn in sorted(plan.assignments, key=lambda a: (a.table_id, a.guest_id)):
        g = guest_map.get(asgn.guest_id)
        writer.writerow(
            {
                "plan_id": plan.plan_id,
                "version": plan.version,
                "guest_id": asgn.guest_id,
                "guest_name": asgn.guest_name,
                "table_id": asgn.table_id,
                "table_label": asgn.table_label or "",
                "zone": asgn.zone.value,
                "elderly": g.elderly if g else False,
                "wheelchair_required": g.wheelchair_required if g else False,
                "vip": g.vip if g else False,
                "family_group_id": (g.family_group_id or "") if g else "",
                "rationale": ";".join(asgn.rationale),
            }
        )
    return output.getvalue().encode("utf-8")


def export_plan_to_json(plan: StoredSeatingPlan) -> bytes:
    """Serialize a StoredSeatingPlan into deterministic UTF-8 JSON bytes."""
    payload = plan.model_dump(mode="json")
    return json.dumps(payload, sort_keys=True, indent=2).encode("utf-8")

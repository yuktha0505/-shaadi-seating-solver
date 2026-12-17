"""Validated domain models for Shaadi Seating Solver."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Dict, List, Optional, Set, Tuple
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def _require_non_empty(value: str, field_name: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{field_name} must be a non-empty string.")
    return cleaned


class ZoneType(str, Enum):
    """Winter venue micro-climate and spatial zone classification."""

    WARM_HEATED = "warm_heated"
    SHELTERED_NEUTRAL = "sheltered_neutral"
    COLD_DRAUGHT = "cold_draught"
    VIP_STAGE = "vip_stage"


class ValidationStatus(str, Enum):
    """Outcome classification separating hard validity, soft tradeoffs, infeasibility, and timeouts."""

    VALID = "VALID"
    VALID_WITH_SOFT_VIOLATIONS = "VALID_WITH_SOFT_VIOLATIONS"
    INVALID_HARD_CONSTRAINTS = "INVALID_HARD_CONSTRAINTS"
    INFEASIBLE = "INFEASIBLE"
    SOLVER_TIMEOUT_OR_UNKNOWN = "SOLVER_TIMEOUT_OR_UNKNOWN"


class SeatingPreference(BaseModel):
    """Guest-level seating preferences (soft unless pinned_table_id is specified)."""

    model_config = ConfigDict(extra="forbid")

    preferred_zones: List[ZoneType] = Field(default_factory=list)
    prefer_warm_seating: bool = False
    prefer_quiet_zone: bool = False
    prefer_with_family: bool = True
    pinned_table_id: Optional[str] = None

    @field_validator("pinned_table_id")
    @classmethod
    def validate_pinned_table(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "pinned_table_id")


class Guest(BaseModel):
    """Wedding guest profile with accessibility, winter comfort, and social constraints."""

    model_config = ConfigDict(extra="forbid")

    guest_id: str
    name: str
    elderly: bool = False
    wheelchair_required: bool = False
    family_group_id: Optional[str] = None
    incompatible_guest_ids: List[str] = Field(default_factory=list)
    vip: bool = False
    preferences: SeatingPreference = Field(default_factory=SeatingPreference)

    @field_validator("guest_id")
    @classmethod
    def validate_guest_id(cls, v: str) -> str:
        return _require_non_empty(v, "guest_id")

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        return _require_non_empty(v, "name")

    @field_validator("family_group_id")
    @classmethod
    def validate_family_group_id(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "family_group_id")

    @field_validator("incompatible_guest_ids")
    @classmethod
    def validate_incompat_ids(cls, v: List[str]) -> List[str]:
        seen: Set[str] = set()
        deduped: List[str] = []
        for item in v:
            cleaned = _require_non_empty(item, "incompatible_guest_id")
            if cleaned not in seen:
                seen.add(cleaned)
                deduped.append(cleaned)
        return deduped

    @model_validator(mode="after")
    def reject_self_incompatibility(self) -> "Guest":
        if self.guest_id in self.incompatible_guest_ids:
            raise ValueError(f"Guest '{self.guest_id}' cannot list themselves as incompatible.")
        return self


class Table(BaseModel):
    """Physical wedding banquet table with winter comfort and accessibility attributes."""

    model_config = ConfigDict(extra="forbid")

    table_id: str
    label: Optional[str] = None
    capacity: int = Field(..., ge=1, le=50)
    zone: ZoneType
    wheelchair_accessible: bool = False
    max_wheelchairs: Optional[int] = Field(default=None, ge=0, le=50)
    has_heating_shelter: bool = False
    draught_exposed: bool = False

    @field_validator("table_id")
    @classmethod
    def validate_table_id(cls, v: str) -> str:
        return _require_non_empty(v, "table_id")

    @field_validator("label")
    @classmethod
    def validate_label(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "label")

    @model_validator(mode="after")
    def validate_accessibility_and_capacity(self) -> "Table":
        if not self.wheelchair_accessible and self.max_wheelchairs is not None and self.max_wheelchairs > 0:
            raise ValueError(
                f"Table '{self.table_id}' is not wheelchair_accessible but specifies max_wheelchairs={self.max_wheelchairs}."
            )
        if self.max_wheelchairs is not None and self.max_wheelchairs > self.capacity:
            raise ValueError(
                f"Table '{self.table_id}' max_wheelchairs ({self.max_wheelchairs}) exceeds capacity ({self.capacity})."
            )
        return self

    def effective_max_wheelchairs(self, venue_default: int = 2) -> int:
        """Return effective wheelchair slot limit for this table."""
        if not self.wheelchair_accessible:
            return 0
        limit = self.max_wheelchairs if self.max_wheelchairs is not None else venue_default
        return min(limit, self.capacity)

    def is_warm_sheltered(self) -> bool:
        """True if table provides warm, draught-free seating suitable for elderly guests."""
        if self.draught_exposed or self.zone == ZoneType.COLD_DRAUGHT:
            return False
        return self.has_heating_shelter or self.zone in (ZoneType.WARM_HEATED, ZoneType.VIP_STAGE)


class Venue(BaseModel):
    """Wedding venue configuration containing all tables and venue-wide defaults."""

    model_config = ConfigDict(extra="forbid")

    venue_id: str
    name: str
    tables: List[Table] = Field(..., min_length=1)
    default_max_wheelchairs_per_accessible_table: int = Field(default=2, ge=1, le=20)
    notes: Optional[str] = None

    @field_validator("venue_id")
    @classmethod
    def validate_venue_id(cls, v: str) -> str:
        return _require_non_empty(v, "venue_id")

    @field_validator("name")
    @classmethod
    def validate_venue_name(cls, v: str) -> str:
        return _require_non_empty(v, "name")

    @model_validator(mode="after")
    def validate_unique_table_ids(self) -> "Venue":
        seen: Set[str] = set()
        duplicates: List[str] = []
        for tbl in self.tables:
            if tbl.table_id in seen:
                duplicates.append(tbl.table_id)
            seen.add(tbl.table_id)
        if duplicates:
            raise ValueError(f"Duplicate table_id values found in venue '{self.venue_id}': {sorted(set(duplicates))}")
        return self


class SeatingAssignment(BaseModel):
    """Assignment of a single guest to a specific table."""

    model_config = ConfigDict(extra="forbid")

    guest_id: str
    guest_name: str
    table_id: str
    table_label: Optional[str] = None
    zone: ZoneType
    rationale: List[str] = Field(default_factory=list)


class TableSummary(BaseModel):
    """Per-table occupancy and demographic summary for inspection."""

    model_config = ConfigDict(extra="forbid")

    table_id: str
    label: Optional[str] = None
    zone: ZoneType
    capacity: int
    assigned_count: int
    wheelchair_count: int
    max_wheelchairs: int
    elderly_count: int
    vip_count: int
    guest_ids: List[str] = Field(default_factory=list)


class SeatingPlan(BaseModel):
    """Complete seating allocation for a venue."""

    model_config = ConfigDict(extra="forbid")

    venue_id: str
    assignments: List[SeatingAssignment]
    table_summaries: List[TableSummary] = Field(default_factory=list)


class HardViolation(BaseModel):
    """Represents a mandatory constraint violation found by the independent validator."""

    model_config = ConfigDict(extra="forbid")

    code: str
    message: str
    guest_ids: List[str] = Field(default_factory=list)
    table_id: Optional[str] = None


class PreferenceViolation(BaseModel):
    """Represents an unmet soft preference in a valid seating plan."""

    model_config = ConfigDict(extra="forbid")

    code: str
    message: str
    penalty_weight: float
    guest_ids: List[str] = Field(default_factory=list)
    table_id: Optional[str] = None


class PlanValidationReport(BaseModel):
    """Independent validation report for any seating plan."""

    model_config = ConfigDict(extra="forbid")

    status: ValidationStatus
    is_hard_valid: bool
    hard_violation_count: int
    soft_violation_count: int
    hard_violations: List[HardViolation] = Field(default_factory=list)
    preference_violations: List[PreferenceViolation] = Field(default_factory=list)
    total_guests_checked: int
    total_tables_used: int


class OptimizationResult(BaseModel):
    """Full response returned by the seating optimization service."""

    model_config = ConfigDict(extra="forbid")

    venue_id: str
    solver_status: str
    validation_status: ValidationStatus
    objective_value: Optional[float] = None
    solve_duration_ms: float
    plan: Optional[SeatingPlan] = None
    validation_report: Optional[PlanValidationReport] = None
    preference_violations: List[PreferenceViolation] = Field(default_factory=list)
    diagnostics: List[str] = Field(default_factory=list)


class GuestPreferenceUpdate(BaseModel):
    """Partial update to an existing guest's requirements or seating preferences."""

    model_config = ConfigDict(extra="forbid")

    guest_id: str
    name: Optional[str] = None
    elderly: Optional[bool] = None
    wheelchair_required: Optional[bool] = None
    family_group_id: Optional[str] = None
    incompatible_guest_ids: Optional[List[str]] = None
    vip: Optional[bool] = None
    preferences: Optional[SeatingPreference] = None

    @field_validator("guest_id")
    @classmethod
    def validate_guest_id(cls, v: str) -> str:
        return _require_non_empty(v, "guest_id")

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "name")

    @field_validator("family_group_id")
    @classmethod
    def validate_family_group_id(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "family_group_id")

    @field_validator("incompatible_guest_ids")
    @classmethod
    def validate_incompat_ids(cls, v: Optional[List[str]]) -> Optional[List[str]]:
        if v is None:
            return None
        seen: Set[str] = set()
        deduped: List[str] = []
        for item in v:
            cleaned = _require_non_empty(item, "incompatible_guest_id")
            if cleaned not in seen:
                seen.add(cleaned)
                deduped.append(cleaned)
        return deduped

    @model_validator(mode="after")
    def reject_self_incompatibility(self) -> "GuestPreferenceUpdate":
        if (
            self.incompatible_guest_ids is not None
            and self.guest_id in self.incompatible_guest_ids
        ):
            raise ValueError(
                f"Guest '{self.guest_id}' cannot list themselves as incompatible."
            )
        return self


class RsvpChangeRequest(BaseModel):
    """Batch of RSVP additions, cancellations, and preference updates."""

    model_config = ConfigDict(extra="forbid")

    add_guests: List[Guest] = Field(default_factory=list)
    cancel_guest_ids: List[str] = Field(default_factory=list)
    update_guests: List[GuestPreferenceUpdate] = Field(default_factory=list)

    @field_validator("cancel_guest_ids")
    @classmethod
    def validate_cancel_ids(cls, v: List[str]) -> List[str]:
        seen: Set[str] = set()
        cleaned_list: List[str] = []
        for item in v:
            cleaned = _require_non_empty(item, "cancel_guest_id")
            if cleaned in seen:
                raise ValueError(f"Duplicate guest_id '{cleaned}' in cancel_guest_ids.")
            seen.add(cleaned)
            cleaned_list.append(cleaned)
        return cleaned_list

    @model_validator(mode="after")
    def validate_internal_consistency(self) -> "RsvpChangeRequest":
        add_ids: Set[str] = set()
        for g in self.add_guests:
            if g.guest_id in add_ids:
                raise ValueError(f"Duplicate guest_id '{g.guest_id}' in add_guests.")
            add_ids.add(g.guest_id)

        update_ids: Set[str] = set()
        for u in self.update_guests:
            if u.guest_id in update_ids:
                raise ValueError(f"Duplicate guest_id '{u.guest_id}' in update_guests.")
            update_ids.add(u.guest_id)

        cancel_ids = set(self.cancel_guest_ids)

        overlap_add_cancel = sorted(add_ids & cancel_ids)
        if overlap_add_cancel:
            raise ValueError(
                f"Guest(s) cannot be both added and cancelled in one request: {overlap_add_cancel}"
            )
        overlap_add_update = sorted(add_ids & update_ids)
        if overlap_add_update:
            raise ValueError(
                f"Guest(s) cannot be both added and updated in one request: {overlap_add_update}"
            )
        overlap_cancel_update = sorted(cancel_ids & update_ids)
        if overlap_cancel_update:
            raise ValueError(
                f"Guest(s) cannot be both cancelled and updated in one request: {overlap_cancel_update}"
            )
        return self

    def is_empty(self) -> bool:
        return not (self.add_guests or self.cancel_guest_ids or self.update_guests)


class GuestMovementRecord(BaseModel):
    """Per-guest movement and status delta between plan versions."""

    model_config = ConfigDict(extra="forbid")

    guest_id: str
    guest_name: str
    previous_table_id: Optional[str] = None
    new_table_id: Optional[str] = None
    is_newly_added: bool = False
    is_cancelled: bool = False
    moved: bool = False
    reason: str


class MovementReport(BaseModel):
    """Structured summary of guest and table perturbations after reoptimization."""

    model_config = ConfigDict(extra="forbid")

    active_guests_before: int
    active_guests_after: int
    added_count: int
    cancelled_count: int
    updated_count: int
    existing_guests_moved: int
    tables_affected_count: int
    affected_table_ids: List[str] = Field(default_factory=list)
    guest_movements: List[GuestMovementRecord] = Field(default_factory=list)


class StoredSeatingPlan(BaseModel):
    """Versioned seating plan persisted in the plan store."""

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    version: int = Field(..., ge=1)
    venue: Venue
    active_guests: List[Guest]
    assignments: List[SeatingAssignment]
    table_summaries: List[TableSummary] = Field(default_factory=list)
    validation_report: PlanValidationReport
    pending_rsvp_changes: Optional[RsvpChangeRequest] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class ReoptimizationResult(BaseModel):
    """Response returned by minimal-perturbation RSVP reoptimization."""

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    previous_version: int
    new_version: int
    solver_status: str
    validation_status: ValidationStatus
    objective_value: Optional[float] = None
    solve_duration_ms: float
    plan: Optional[StoredSeatingPlan] = None
    movement_report: Optional[MovementReport] = None
    validation_report: Optional[PlanValidationReport] = None
    preference_violations: List[PreferenceViolation] = Field(default_factory=list)
    diagnostics: List[str] = Field(default_factory=list)
    previous_plan_preserved: bool = True


def apply_rsvp_changes(
    venue: Venue,
    current_guests: List[Guest],
    changes: RsvpChangeRequest,
) -> Tuple[List[Guest], Set[str], Set[str], Set[str]]:
    """
    Validate and apply RSVP additions, cancellations, and preference updates
    without mutating current_guests in place.

    Returns (updated_guest_list, added_ids, cancelled_ids, updated_ids).
    """
    current_map: Dict[str, Guest] = {g.guest_id: g.model_copy(deep=True) for g in current_guests}

    for cid in changes.cancel_guest_ids:
        if cid not in current_map:
            raise ValueError(f"Cannot cancel nonexistent guest '{cid}'.")

    for upd in changes.update_guests:
        if upd.guest_id not in current_map:
            raise ValueError(f"Cannot update nonexistent guest '{upd.guest_id}'.")

    for new_g in changes.add_guests:
        if new_g.guest_id in current_map:
            raise ValueError(
                f"Cannot add guest '{new_g.guest_id}': guest_id already exists in active plan."
            )

    cancelled_ids = set(changes.cancel_guest_ids)
    for cid in cancelled_ids:
        del current_map[cid]

    updated_ids: Set[str] = set()
    for upd in changes.update_guests:
        existing = current_map[upd.guest_id]
        patch_data: Dict[str, object] = {}
        fields_set = upd.model_fields_set
        if "name" in fields_set and upd.name is not None:
            patch_data["name"] = upd.name
        if "elderly" in fields_set:
            if upd.elderly is None:
                raise ValueError(f"Guest '{upd.guest_id}' elderly flag cannot be null.")
            patch_data["elderly"] = upd.elderly
        if "wheelchair_required" in fields_set:
            if upd.wheelchair_required is None:
                raise ValueError(f"Guest '{upd.guest_id}' wheelchair_required flag cannot be null.")
            patch_data["wheelchair_required"] = upd.wheelchair_required
        if "family_group_id" in fields_set:
            patch_data["family_group_id"] = upd.family_group_id
        if "incompatible_guest_ids" in fields_set:
            if upd.incompatible_guest_ids is None:
                raise ValueError(f"Guest '{upd.guest_id}' incompatible_guest_ids cannot be null.")
            patch_data["incompatible_guest_ids"] = list(upd.incompatible_guest_ids)
        if "vip" in fields_set:
            if upd.vip is None:
                raise ValueError(f"Guest '{upd.guest_id}' vip flag cannot be null.")
            patch_data["vip"] = upd.vip
        if "preferences" in fields_set:
            if upd.preferences is None:
                raise ValueError(f"Guest '{upd.guest_id}' preferences cannot be null.")
            patch_data["preferences"] = upd.preferences

        current_map[upd.guest_id] = existing.model_copy(update=patch_data)
        updated_ids.add(upd.guest_id)

    added_ids: Set[str] = set()
    for new_g in changes.add_guests:
        current_map[new_g.guest_id] = new_g.model_copy(deep=True)
        added_ids.add(new_g.guest_id)

    if not current_map:
        raise ValueError("Resulting active guest list cannot be empty after RSVP cancellations.")

    # Clean references to cancelled guests if any remaining guest previously listed them as incompatible,
    # OR keep strict check? Wait: if G03 was incompatible with cancelled G15, G15 is no longer active—
    # cleaning cancelled IDs from other guests' incompatible_guest_ids prevents false dangling-ID errors
    # on valid cancellations while still rejecting references to never-existent IDs!
    for gid, guest in current_map.items():
        if any(ic in cancelled_ids for ic in guest.incompatible_guest_ids):
            filtered = [ic for ic in guest.incompatible_guest_ids if ic not in cancelled_ids]
            current_map[gid] = guest.model_copy(update={"incompatible_guest_ids": filtered})

    next_guests = list(current_map.values())
    validate_cross_references(venue, next_guests)
    return next_guests, added_ids, cancelled_ids, updated_ids


def validate_cross_references(
    venue: Venue,
    guests: List[Guest],
) -> Tuple[Dict[str, Guest], Dict[str, Table], List[Tuple[str, str]]]:
    """
    Validate guest uniqueness and cross-entity references (incompatible IDs, pinned tables).
    Returns (guest_map, table_map, normalized_incompatible_pairs) or raises ValueError.
    """
    if not guests:
        raise ValueError("At least one guest is required.")

    table_map: Dict[str, Table] = {t.table_id: t for t in venue.tables}
    guest_map: Dict[str, Guest] = {}
    dup_guests: List[str] = []

    for g in guests:
        if g.guest_id in guest_map:
            dup_guests.append(g.guest_id)
        else:
            guest_map[g.guest_id] = g

    if dup_guests:
        raise ValueError(f"Duplicate guest_id values found: {sorted(set(dup_guests))}")

    errors: List[str] = []
    pair_set: Set[Tuple[str, str]] = set()

    for g in guests:
        for bad_id in g.incompatible_guest_ids:
            if bad_id not in guest_map:
                errors.append(
                    f"Guest '{g.guest_id}' references unknown incompatible_guest_id '{bad_id}'."
                )
            else:
                a, b = sorted((g.guest_id, bad_id))
                pair_set.add((a, b))

        pinned = g.preferences.pinned_table_id
        if pinned is not None and pinned not in table_map:
            errors.append(
                f"Guest '{g.guest_id}' references unknown pinned_table_id '{pinned}'."
            )

    if errors:
        raise ValueError(" | ".join(errors))

    return guest_map, table_map, sorted(pair_set)

"""Validated domain models for Shaadi Seating Solver."""

from __future__ import annotations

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

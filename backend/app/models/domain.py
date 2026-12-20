"""Validated domain models for Shaadi Seating Solver."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Literal, Optional, Set, Tuple
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    field_validator,
    model_serializer,
    model_validator,
)

from app.core.weights import DEFAULT_WEIGHTS, ObjectiveWeights


def _require_non_empty(value: str, field_name: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{field_name} must be a non-empty string.")
    return cleaned


class ZoneType(str, Enum):
    """Winter venue micro-climate and spatial thermal classification."""

    WARM_HEATED = "warm_heated"
    SHELTERED_NEUTRAL = "sheltered_neutral"
    COLD_DRAUGHT = "cold_draught"
    VIP_STAGE = "vip_stage"


class ZoneOperationalState(str, Enum):
    """Live operational state of a physical venue zone."""

    NORMAL = "NORMAL"
    REDUCED_HEATING = "REDUCED_HEATING"
    HEATER_FAILURE = "HEATER_FAILURE"
    UNAVAILABLE = "UNAVAILABLE"


class ComfortRequirement(str, Enum):
    """Explicit guest winter comfort requirement (never inferred from age alone)."""

    REQUIRES_WARM = "REQUIRES_WARM"
    COLD_SENSITIVE = "COLD_SENSITIVE"
    PREFERS_SHELTERED = "PREFERS_SHELTERED"
    STANDARD = "STANDARD"


_DEFAULT_ZONE_NAMES: Dict[ZoneType, str] = {
    ZoneType.VIP_STAGE: "VIP Stage Pavilion",
    ZoneType.WARM_HEATED: "Warm Heated Area",
    ZoneType.SHELTERED_NEUTRAL: "Sheltered Neutral Hall",
    ZoneType.COLD_DRAUGHT: "Cold Draught Perimeter",
}


class VenueZone(BaseModel):
    """Physical venue zone with independent operational state and thermal classification."""

    model_config = ConfigDict(extra="forbid")

    zone_id: str
    name: str
    thermal_classification: ZoneType
    operational_state: ZoneOperationalState = ZoneOperationalState.NORMAL

    @field_validator("zone_id")
    @classmethod
    def validate_zone_id(cls, v: str) -> str:
        return _require_non_empty(v, "zone_id")

    @field_validator("name")
    @classmethod
    def validate_zone_name(cls, v: str) -> str:
        return _require_non_empty(v, "name")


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
    companion_group_id: Optional[str] = None
    comfort_requirement: ComfortRequirement = ComfortRequirement.STANDARD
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

    @field_validator("companion_group_id")
    @classmethod
    def validate_companion_group_id(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "companion_group_id")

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
    zone_id: Optional[str] = None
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

    @field_validator("zone_id")
    @classmethod
    def validate_table_zone_id(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "zone_id")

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

    def static_thermal_tier(self) -> Literal["WARM_BASE", "SHELTERED_BASE", "EXPOSED_BASE"]:
        """Classify underlying physical table thermal tier independent of operational state."""
        if self.draught_exposed or self.zone == ZoneType.COLD_DRAUGHT:
            return "EXPOSED_BASE"
        if self.has_heating_shelter or self.zone in (ZoneType.WARM_HEATED, ZoneType.VIP_STAGE):
            return "WARM_BASE"
        return "SHELTERED_BASE"


def evaluate_table_comfort_outcome(
    guest: Guest,
    table: Table,
    zone: VenueZone,
    weights: ObjectiveWeights = DEFAULT_WEIGHTS,
) -> Tuple[Literal["FORBIDDEN", "PROTECTED", "DEGRADED_FALLBACK", "UNPROTECTED", "STANDARD"], int]:
    """
    Evaluate a single (guest, table, physical zone) pair under the finalized Phase 0 thermal matrix.

    Returns (outcome, stage4_delta_weight) where:
      - FORBIDDEN: physical zone is UNAVAILABLE (hard excluded for all guests)
      - PROTECTED: guest comfort requirement is fully satisfied
      - DEGRADED_FALLBACK: COLD_SENSITIVE seated at REDUCED_HEATING + WARM_BASE (not counted as unprotected, penalized in Stage 4)
      - UNPROTECTED: REQUIRES_WARM or COLD_SENSITIVE seated without adequate protection (minimized in Stage 1)
      - STANDARD: no protection shortfall (PREFERS_SHELTERED or STANDARD; soft penalties tracked via weights)
    """
    if zone.operational_state == ZoneOperationalState.UNAVAILABLE:
        return "FORBIDDEN", 0

    tier = table.static_thermal_tier()
    state = zone.operational_state
    req = guest.comfort_requirement

    if req == ComfortRequirement.REQUIRES_WARM:
        if state == ZoneOperationalState.NORMAL and tier == "WARM_BASE":
            return "PROTECTED", 0
        # Unprotected fallback; exposed seating receives extra Stage 4 penalty
        return "UNPROTECTED", (weights.unprotected_exposed_fallback_penalty if tier == "EXPOSED_BASE" else 0)

    if req == ComfortRequirement.COLD_SENSITIVE:
        if state == ZoneOperationalState.NORMAL and tier == "WARM_BASE":
            return "PROTECTED", 0
        if state == ZoneOperationalState.REDUCED_HEATING and tier == "WARM_BASE":
            return "DEGRADED_FALLBACK", weights.cold_sensitive_degraded_heat_penalty
        return "UNPROTECTED", (weights.unprotected_exposed_fallback_penalty if tier == "EXPOSED_BASE" else 0)

    if req == ComfortRequirement.PREFERS_SHELTERED:
        if state == ZoneOperationalState.NORMAL and tier in ("WARM_BASE", "SHELTERED_BASE"):
            return "STANDARD", 0
        if tier == "EXPOSED_BASE":
            if state == ZoneOperationalState.HEATER_FAILURE:
                return "STANDARD", weights.prefers_sheltered_heater_failure_exposed_penalty
            return "STANDARD", weights.prefers_sheltered_exposed_penalty
        return "STANDARD", weights.prefers_sheltered_degraded_penalty

    return "STANDARD", 0


class Venue(BaseModel):
    """Wedding venue configuration containing physical zones, tables, and venue defaults."""

    model_config = ConfigDict(extra="forbid")

    venue_id: str
    name: str
    zones: List[VenueZone] = Field(default_factory=list)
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
    def validate_unique_table_and_zone_refs(self) -> "Venue":
        seen: Set[str] = set()
        duplicates: List[str] = []
        for tbl in self.tables:
            if tbl.table_id in seen:
                duplicates.append(tbl.table_id)
            seen.add(tbl.table_id)
        if duplicates:
            raise ValueError(
                f"Duplicate table_id values found in venue '{self.venue_id}': {sorted(set(duplicates))}"
            )

        if not self.zones:
            assigned_ids = [t.table_id for t in self.tables if t.zone_id is not None]
            if assigned_ids:
                raise ValueError(
                    f"Venue '{self.venue_id}' has tables with explicit zone_id ({assigned_ids}) "
                    "but defines no physical zones in 'zones'."
                )
            # Legacy compatibility: synthesize one physical VenueZone per distinct thermal class
            synthesized_zones: List[VenueZone] = []
            seen_types: Set[ZoneType] = set()
            updated_tables: List[Table] = []
            for tbl in self.tables:
                synth_id = f"zone_{tbl.zone.value}"
                if tbl.zone not in seen_types:
                    seen_types.add(tbl.zone)
                    synthesized_zones.append(
                        VenueZone(
                            zone_id=synth_id,
                            name=_DEFAULT_ZONE_NAMES.get(tbl.zone, tbl.zone.value),
                            thermal_classification=tbl.zone,
                            operational_state=ZoneOperationalState.NORMAL,
                        )
                    )
                updated_tables.append(tbl.model_copy(update={"zone_id": synth_id}))
            self.zones = synthesized_zones
            self.tables = updated_tables
            return self

        zone_map: Dict[str, VenueZone] = {}
        dup_zones: List[str] = []
        for vz in self.zones:
            if vz.zone_id in zone_map:
                dup_zones.append(vz.zone_id)
            else:
                zone_map[vz.zone_id] = vz
        if dup_zones:
            raise ValueError(
                f"Duplicate zone_id values found in venue '{self.venue_id}': {sorted(set(dup_zones))}"
            )

        for tbl in self.tables:
            if tbl.zone_id is None:
                raise ValueError(
                    f"Table '{tbl.table_id}' is missing zone_id while venue '{self.venue_id}' defines explicit zones."
                )
            if tbl.zone_id not in zone_map:
                raise ValueError(
                    f"Table '{tbl.table_id}' references unknown zone_id '{tbl.zone_id}' in venue '{self.venue_id}'."
                )
            phys_zone = zone_map[tbl.zone_id]
            if phys_zone.thermal_classification != tbl.zone:
                raise ValueError(
                    f"Table '{tbl.table_id}' zone '{tbl.zone.value}' does not match physical zone "
                    f"'{tbl.zone_id}' thermal_classification '{phys_zone.thermal_classification.value}'."
                )
        return self

    def get_zone(self, zone_id: str) -> VenueZone:
        """Return the physical VenueZone matching zone_id or raise ValueError."""
        for vz in self.zones:
            if vz.zone_id == zone_id:
                return vz
        raise ValueError(f"Unknown zone_id '{zone_id}' in venue '{self.venue_id}'.")

    def get_table_zone(self, table: Table) -> VenueZone:
        """Resolve the physical VenueZone for a given Table."""
        if table.zone_id is None:
            raise ValueError(f"Table '{table.table_id}' has no assigned zone_id.")
        return self.get_zone(table.zone_id)

    def zones_with_thermal_class(self, thermal_class: ZoneType) -> List[VenueZone]:
        """Return all physical zones matching a given thermal classification."""
        return [vz for vz in self.zones if vz.thermal_classification == thermal_class]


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
    companion_group_id: Optional[str] = None
    comfort_requirement: Optional[ComfortRequirement] = None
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

    @field_validator("companion_group_id")
    @classmethod
    def validate_companion_group_id(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "companion_group_id")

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

    @model_serializer(mode="wrap")
    def _serialize_preserving_unset(
        self, handler: SerializerFunctionWrapHandler
    ) -> Dict[str, Any]:
        """Omit unset optional fields while keeping explicit null clears (e.g., family/companion)."""
        serialized = handler(self)
        fields_set = self.model_fields_set
        return {
            key: value
            for key, value in serialized.items()
            if key == "guest_id" or key in fields_set
        }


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


class ColdWaveProposal(BaseModel):
    """Pending Cold Wave incident proposal stored separately from active seating until approved."""

    model_config = ConfigDict(extra="forbid")

    proposal_id: str
    plan_id: str
    base_version: int = Field(..., ge=1)
    base_revision: int = Field(..., ge=1)
    target_zone_id: str
    target_operational_state: ZoneOperationalState
    previous_zones: List[VenueZone]
    proposed_zones: List[VenueZone]
    allow_pin_override: bool = True
    proposed_assignments: List[SeatingAssignment]
    proposed_table_summaries: List[TableSummary] = Field(default_factory=list)
    proposed_validation_report: PlanValidationReport
    solver_status: str
    is_optimal_proven: bool
    stage_statuses: Dict[str, str] = Field(default_factory=dict)
    unprotected_count: int = Field(..., ge=0)
    requires_warm_unprotected_count: int = Field(..., ge=0)
    cold_sensitive_unprotected_count: int = Field(..., ge=0)
    pin_override_count: int = Field(..., ge=0)
    weighted_movement_cost: Optional[float] = None
    comfort_objective_value: Optional[float] = None
    solve_duration_ms: float
    unprotected_guests: List["UnprotectedGuestRecord"] = Field(default_factory=list)
    overridden_pins: List["PinOverrideRecord"] = Field(default_factory=list)
    diagnostics: List[str] = Field(default_factory=list)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    @field_validator("proposal_id", "plan_id", "target_zone_id")
    @classmethod
    def validate_proposal_ids(cls, v: str, info) -> str:
        return _require_non_empty(v, info.field_name)


class StoredSeatingPlan(BaseModel):
    """Versioned seating plan persisted in the plan store."""

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    owner_id: Optional[str] = None
    version: int = Field(..., ge=1)
    revision: int = Field(default=1, ge=1)
    venue: Venue
    active_guests: List[Guest]
    assignments: List[SeatingAssignment]
    table_summaries: List[TableSummary] = Field(default_factory=list)
    validation_report: PlanValidationReport
    pending_rsvp_changes: Optional[RsvpChangeRequest] = None
    pending_cold_wave_proposal: Optional[ColdWaveProposal] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    @field_validator("owner_id")
    @classmethod
    def validate_optional_owner_id(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _require_non_empty(v, "owner_id")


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


class PinOverrideRecord(BaseModel):
    """Explicit record of a pinned table overridden during Cold Wave incident optimization."""

    model_config = ConfigDict(extra="forbid")

    guest_id: str
    guest_name: str
    pinned_table_id: str
    assigned_table_id: str
    reason: str

    @field_validator("guest_id", "guest_name", "pinned_table_id", "assigned_table_id")
    @classmethod
    def validate_non_empty_fields(cls, v: str, info) -> str:
        return _require_non_empty(v, info.field_name)

    @field_validator("reason")
    @classmethod
    def validate_meaningful_reason(cls, v: str) -> str:
        cleaned = _require_non_empty(v, "reason")
        if len(cleaned) < 3 or not any(ch.isalnum() for ch in cleaned):
            raise ValueError("reason must be a meaningful explanation (at least 3 characters with alphanumeric text).")
        return cleaned

    @model_validator(mode="after")
    def validate_distinct_tables(self) -> "PinOverrideRecord":
        if self.pinned_table_id == self.assigned_table_id:
            raise ValueError(
                f"PinOverrideRecord for guest '{self.guest_id}' must reference distinct pinned and assigned tables."
            )
        return self


class UnprotectedGuestRecord(BaseModel):
    """Explicit record of a protected guest who could not receive protected warm seating."""

    model_config = ConfigDict(extra="forbid")

    guest_id: str
    guest_name: str
    comfort_requirement: ComfortRequirement
    assigned_table_id: str
    assigned_zone_id: str
    thermal_classification: ZoneType
    zone_operational_state: ZoneOperationalState


class ColdWaveOptimizationResult(BaseModel):
    """Result returned by Cold Wave Phase 2 four-stage lexicographic incident optimization."""

    model_config = ConfigDict(extra="forbid")

    venue_id: str
    solver_status: str
    validation_status: ValidationStatus
    is_optimal_proven: bool
    stage_statuses: Dict[str, str] = Field(default_factory=dict)
    unprotected_count: Optional[int] = None
    requires_warm_unprotected_count: Optional[int] = None
    cold_sensitive_unprotected_count: Optional[int] = None
    pin_override_count: Optional[int] = None
    weighted_movement_cost: Optional[float] = None
    comfort_objective_value: Optional[float] = None
    solve_duration_ms: float
    plan: Optional[SeatingPlan] = None
    unprotected_guests: List[UnprotectedGuestRecord] = Field(default_factory=list)
    overridden_pins: List[PinOverrideRecord] = Field(default_factory=list)
    validation_report: Optional[PlanValidationReport] = None
    diagnostics: List[str] = Field(default_factory=list)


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
        if "companion_group_id" in fields_set:
            patch_data["companion_group_id"] = upd.companion_group_id
        if "comfort_requirement" in fields_set:
            if upd.comfort_requirement is None:
                raise ValueError(f"Guest '{upd.guest_id}' comfort_requirement cannot be null.")
            patch_data["comfort_requirement"] = upd.comfort_requirement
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
    allow_incident_pin_override: bool = False,
) -> Tuple[Dict[str, Guest], Dict[str, Table], List[Tuple[str, str]]]:
    """
    Validate guest uniqueness and cross-entity references (incompatible IDs, pinned tables).
    When allow_incident_pin_override=True (Cold Wave incident optimization/validation),
    companion-group eligibility checks venue-wide non-UNAVAILABLE tables rather than failing
    early when a single pinned table becomes UNAVAILABLE or wheelchair-inaccessible.
    Returns (guest_map, table_map, normalized_incompatible_pairs) or raises ValueError.
    """
    if not guests:
        raise ValueError("At least one guest is required.")

    table_map: Dict[str, Table] = {t.table_id: t for t in venue.tables}
    zone_map: Dict[str, VenueZone] = {z.zone_id: z for z in venue.zones}
    for tbl in venue.tables:
        if tbl.zone_id is None:
            raise ValueError(f"Table '{tbl.table_id}' has no resolved zone_id in venue '{venue.venue_id}'.")
        if tbl.zone_id not in zone_map:
            raise ValueError(
                f"Table '{tbl.table_id}' references unknown zone_id '{tbl.zone_id}' in venue '{venue.venue_id}'."
            )
        if zone_map[tbl.zone_id].thermal_classification != tbl.zone:
            raise ValueError(
                f"Table '{tbl.table_id}' zone '{tbl.zone.value}' mismatches physical zone "
                f"'{tbl.zone_id}' ({zone_map[tbl.zone_id].thermal_classification.value})."
            )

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
    companion_groups: Dict[str, List[Guest]] = {}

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

        if g.companion_group_id is not None:
            companion_groups.setdefault(g.companion_group_id, []).append(g)

    # Validate companion_group_id integrity without altering optimizer constraints in Phase 1
    default_wc = venue.default_max_wheelchairs_per_accessible_table
    for cg_id, members in sorted(companion_groups.items()):
        if len(members) < 2:
            errors.append(
                f"Companion group '{cg_id}' requires at least 2 members, found {len(members)} ({[m.guest_id for m in members]})."
            )
            continue

        member_ids = {m.guest_id for m in members}
        for m in members:
            conflict = sorted(set(m.incompatible_guest_ids) & member_ids)
            if conflict:
                errors.append(
                    f"Companion group '{cg_id}' contains incompatible members: '{m.guest_id}' and {conflict}."
                )

        pins = sorted(
            {m.preferences.pinned_table_id for m in members if m.preferences.pinned_table_id is not None}
        )
        if len(pins) > 1:
            errors.append(
                f"Companion group '{cg_id}' has conflicting pinned_table_id values: {pins}."
            )
        elif len(pins) == 1 and pins[0] not in table_map:
            # Unknown pinned table already reported above
            continue
        else:
            wc_needed = sum(1 for m in members if m.wheelchair_required)
            use_venue_wide = allow_incident_pin_override or len(pins) == 0
            candidate_tables = venue.tables if use_venue_wide else [table_map[pins[0]]]
            has_eligible_table = False
            for tbl in candidate_tables:
                phys_zone = zone_map[tbl.zone_id]  # type: ignore[index]
                if phys_zone.operational_state == ZoneOperationalState.UNAVAILABLE:
                    continue
                if tbl.capacity < len(members):
                    continue
                if wc_needed > 0 and (
                    not tbl.wheelchair_accessible
                    or tbl.effective_max_wheelchairs(default_wc) < wc_needed
                ):
                    continue
                has_eligible_table = True
                break
            if not has_eligible_table:
                errors.append(
                    f"Companion group '{cg_id}' ({len(members)} guests, {wc_needed} wheelchair) "
                    "cannot fit on any eligible table in the venue."
                )

    if errors:
        raise ValueError(" | ".join(errors))

    return guest_map, table_map, sorted(pair_set)

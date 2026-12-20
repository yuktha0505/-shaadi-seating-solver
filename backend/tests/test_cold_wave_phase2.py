"""Cold Wave Phase 2 tests: 4-stage lexicographic incident optimizer, companion groups, thermal rules, and independent validator."""

from pathlib import Path
from unittest.mock import patch

import pytest
from ortools.sat.python import cp_model
from pydantic import ValidationError

from app.core.weights import ObjectiveWeights

from app.models.domain import (
    ComfortRequirement,
    Guest,
    PinOverrideRecord,
    SeatingPreference,
    Table,
    ValidationStatus,
    Venue,
    VenueZone,
    ZoneOperationalState,
    ZoneType,
    evaluate_table_comfort_outcome,
)
from app.services.seating_service import run_cold_wave_incident_optimization
from app.services.validator import collect_unprotected_guests, validate_cold_wave_plan


def _build_two_wing_venue(
    east_state: ZoneOperationalState = ZoneOperationalState.NORMAL,
    west_state: ZoneOperationalState = ZoneOperationalState.NORMAL,
    neutral_state: ZoneOperationalState = ZoneOperationalState.NORMAL,
    lawn_state: ZoneOperationalState = ZoneOperationalState.NORMAL,
) -> Venue:
    return Venue(
        venue_id="two-wing-cw",
        name="Cold Wave Courtyard",
        default_max_wheelchairs_per_accessible_table=1,
        zones=[
            VenueZone(
                zone_id="Z_EAST",
                name="East Heated Canopy",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=east_state,
            ),
            VenueZone(
                zone_id="Z_WEST",
                name="West Heated Canopy",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=west_state,
            ),
            VenueZone(
                zone_id="Z_NEUTRAL",
                name="Center Shamiyana",
                thermal_classification=ZoneType.SHELTERED_NEUTRAL,
                operational_state=neutral_state,
            ),
            VenueZone(
                zone_id="Z_LAWN",
                name="North Lawn Flap",
                thermal_classification=ZoneType.COLD_DRAUGHT,
                operational_state=lawn_state,
            ),
        ],
        tables=[
            Table(
                table_id="T_EAST",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z_EAST",
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T_WEST",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z_WEST",
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T_NEUT",
                capacity=4,
                zone=ZoneType.SHELTERED_NEUTRAL,
                zone_id="Z_NEUTRAL",
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=False,
            ),
            Table(
                table_id="T_LAWN",
                capacity=4,
                zone=ZoneType.COLD_DRAUGHT,
                zone_id="Z_LAWN",
                wheelchair_accessible=False,
                draught_exposed=True,
            ),
        ],
    )


def test_thermal_matrix_operational_states_and_non_age_inference():
    venue = _build_two_wing_venue(
        east_state=ZoneOperationalState.HEATER_FAILURE,
        west_state=ZoneOperationalState.REDUCED_HEATING,
    )
    t_east = venue.tables[0]  # WARM_BASE + HEATER_FAILURE
    t_west = venue.tables[1]  # WARM_BASE + REDUCED_HEATING
    t_neut = venue.tables[2]  # SHELTERED_BASE + NORMAL
    t_lawn = venue.tables[3]  # EXPOSED_BASE + NORMAL

    g_req = Guest(guest_id="G_REQ", name="Req Warm", comfort_requirement=ComfortRequirement.REQUIRES_WARM)
    g_sens = Guest(guest_id="G_SENS", name="Cold Sens", comfort_requirement=ComfortRequirement.COLD_SENSITIVE)
    g_shelt = Guest(guest_id="G_SH", name="Pref Shelt", comfort_requirement=ComfortRequirement.PREFERS_SHELTERED)
    g_eld_std = Guest(guest_id="G_ELD", name="Elderly Std", elderly=True)  # STANDARD despite elderly=True

    assert g_eld_std.comfort_requirement == ComfortRequirement.STANDARD

    # REQUIRES_WARM only protected on NORMAL + WARM_BASE
    assert evaluate_table_comfort_outcome(g_req, t_west, venue.get_table_zone(t_west))[0] == "UNPROTECTED"
    assert evaluate_table_comfort_outcome(g_req, t_east, venue.get_table_zone(t_east))[0] == "UNPROTECTED"
    assert evaluate_table_comfort_outcome(g_req, t_neut, venue.get_table_zone(t_neut))[0] == "UNPROTECTED"
    assert evaluate_table_comfort_outcome(g_req, t_lawn, venue.get_table_zone(t_lawn))[0] == "UNPROTECTED"

    # COLD_SENSITIVE is DEGRADED_FALLBACK on REDUCED_HEATING + WARM_BASE, UNPROTECTED on HEATER_FAILURE
    assert evaluate_table_comfort_outcome(g_sens, t_west, venue.get_table_zone(t_west)) == ("DEGRADED_FALLBACK", -60)
    assert evaluate_table_comfort_outcome(g_sens, t_east, venue.get_table_zone(t_east))[0] == "UNPROTECTED"

    # PREFERS_SHELTERED allowed cleanly on NORMAL neutral, penalized on failure/exposed
    assert evaluate_table_comfort_outcome(g_shelt, t_neut, venue.get_table_zone(t_neut)) == ("STANDARD", 0)
    assert evaluate_table_comfort_outcome(g_shelt, t_east, venue.get_table_zone(t_east)) == ("STANDARD", -15)
    assert evaluate_table_comfort_outcome(g_shelt, t_lawn, venue.get_table_zone(t_lawn)) == ("STANDARD", -30)

    # Elderly STANDARD does NOT trigger REQUIRES_WARM / COLD_SENSITIVE unprotected
    assert evaluate_table_comfort_outcome(g_eld_std, t_lawn, venue.get_table_zone(t_lawn)) == ("STANDARD", 0)

    # UNAVAILABLE is FORBIDDEN for all requirements
    unavail_zone = VenueZone(
        zone_id="Z_OFF",
        name="Off",
        thermal_classification=ZoneType.WARM_HEATED,
        operational_state=ZoneOperationalState.UNAVAILABLE,
    )
    for g in (g_req, g_sens, g_shelt, g_eld_std):
        assert evaluate_table_comfort_outcome(g, t_east, unavail_zone)[0] == "FORBIDDEN"


def test_two_warm_zones_independent_states_and_before_after_relocation():
    venue_before = _build_two_wing_venue()
    guests = [
        Guest(guest_id="V1", name="Vuln 1", comfort_requirement=ComfortRequirement.REQUIRES_WARM),
        Guest(guest_id="V2", name="Sens 2", comfort_requirement=ComfortRequirement.COLD_SENSITIVE),
        Guest(guest_id="S1", name="Std East", comfort_requirement=ComfortRequirement.STANDARD),
        Guest(guest_id="S2", name="Std Neut", comfort_requirement=ComfortRequirement.STANDARD),
        Guest(guest_id="S3", name="Std Lawn", comfort_requirement=ComfortRequirement.PREFERS_SHELTERED),
    ]
    prev_assignments = {
        "V1": "T_EAST",
        "V2": "T_EAST",
        "S1": "T_EAST",
        "S2": "T_NEUT",
        "S3": "T_NEUT",
    }

    # Fail ONLY Z_EAST while Z_WEST remains NORMAL
    venue_incident = _build_two_wing_venue(east_state=ZoneOperationalState.HEATER_FAILURE)
    res = run_cold_wave_incident_optimization(
        venue=venue_incident,
        guests=guests,
        previous_assignments=prev_assignments,
        time_limit_seconds=5.0,
    )
    assert venue_before.get_zone("Z_WEST").operational_state == ZoneOperationalState.NORMAL
    assert res.solver_status == "OPTIMAL"
    assert res.is_optimal_proven is True
    assert res.unprotected_count == 0
    assert res.plan is not None
    assert res.validation_report is not None
    assert res.validation_report.is_hard_valid is True

    after_map = {a.guest_id: a.table_id for a in res.plan.assignments}
    # Both protected guests move to healthy Z_WEST (T_WEST)
    assert after_map["V1"] == "T_WEST"
    assert after_map["V2"] == "T_WEST"
    # Unaffected STANDARD/PREFERS_SHELTERED guests remain at their prior tables cleanly
    assert after_map["S1"] == "T_EAST"
    assert after_map["S2"] == "T_NEUT"
    assert after_map["S3"] == "T_NEUT"


def test_unavailable_zone_excludes_all_guests():
    venue = _build_two_wing_venue(lawn_state=ZoneOperationalState.UNAVAILABLE)
    guests = [Guest(guest_id=f"S{i}", name=f"Std {i}") for i in range(1, 5)]
    prev = {f"S{i}": "T_LAWN" for i in range(1, 5)}

    res = run_cold_wave_incident_optimization(venue=venue, guests=guests, previous_assignments=prev)
    assert res.solver_status == "OPTIMAL"
    assert res.plan is not None
    for a in res.plan.assignments:
        assert a.table_id != "T_LAWN"


def test_requires_warm_prioritized_over_cold_sensitive_when_warm_shortage():
    venue = Venue(
        venue_id="tight-warm",
        name="Tight Hall",
        zones=[
            VenueZone(zone_id="Z_W", name="Warm", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z_C", name="Cold", thermal_classification=ZoneType.COLD_DRAUGHT),
        ],
        tables=[
            Table(table_id="T_W", capacity=2, zone=ZoneType.WARM_HEATED, zone_id="Z_W", has_heating_shelter=True),
            Table(table_id="T_C", capacity=4, zone=ZoneType.COLD_DRAUGHT, zone_id="Z_C", draught_exposed=True),
        ],
    )
    guests = [
        Guest(guest_id="R1", name="Req 1", comfort_requirement=ComfortRequirement.REQUIRES_WARM),
        Guest(guest_id="R2", name="Req 2", comfort_requirement=ComfortRequirement.REQUIRES_WARM),
        Guest(guest_id="C1", name="Sens 1", comfort_requirement=ComfortRequirement.COLD_SENSITIVE),
        Guest(guest_id="C2", name="Sens 2", comfort_requirement=ComfortRequirement.COLD_SENSITIVE),
    ]
    res = run_cold_wave_incident_optimization(venue=venue, guests=guests)
    assert res.solver_status == "OPTIMAL"
    assert res.is_optimal_proven is True
    assert res.validation_status == ValidationStatus.VALID_WITH_SOFT_VIOLATIONS
    assert res.unprotected_count == 2
    assert res.requires_warm_unprotected_count == 0
    assert res.cold_sensitive_unprotected_count == 2
    assert res.plan is not None

    by_guest = {a.guest_id: a.table_id for a in res.plan.assignments}
    assert by_guest["R1"] == "T_W"
    assert by_guest["R2"] == "T_W"
    assert {u.guest_id for u in res.unprotected_guests} == {"C1", "C2"}


def test_multiple_companion_groups_wheelchair_external_pin_and_incompatibilities():
    venue = _build_two_wing_venue(east_state=ZoneOperationalState.HEATER_FAILURE)
    guests = [
        # Companion group 1 (size 2, 1 wheelchair, REQUIRES_WARM) -> must share T_WEST (only accessible NORMAL warm table!)
        Guest(
            guest_id="C1_A",
            name="Nani WC",
            wheelchair_required=True,
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            companion_group_id="CG_NANI",
        ),
        Guest(
            guest_id="C1_B",
            name="Carer",
            comfort_requirement=ComfortRequirement.STANDARD,
            companion_group_id="CG_NANI",
        ),
        # Companion group 2 (size 2, incompatible with external pinned guest E_PIN on T_LAWN -> shares T_NEUT or T_EAST)
        Guest(
            guest_id="C2_A",
            name="Companion 2A",
            companion_group_id="CG_TWO",
            incompatible_guest_ids=["E_PIN"],
        ),
        Guest(
            guest_id="C2_B",
            name="Companion 2B",
            companion_group_id="CG_TWO",
        ),
        # External guest pinned to T_NEUT (compatible only after CG_TWO picks T_EAST or elsewhere)
        Guest(
            guest_id="E_PIN",
            name="Ext Pinned",
            preferences=SeatingPreference(pinned_table_id="T_NEUT"),
        ),
        # Soft family group (allowed to split across tables unlike companion_group_id)
        Guest(guest_id="F1", name="Fam 1", family_group_id="FAM_SOFT"),
        Guest(guest_id="F2", name="Fam 2", family_group_id="FAM_SOFT"),
        Guest(guest_id="F3", name="Fam 3", family_group_id="FAM_SOFT"),
    ]
    prev = {"C1_A": "T_EAST", "C1_B": "T_EAST", "C2_A": "T_NEUT", "C2_B": "T_NEUT", "E_PIN": "T_NEUT"}
    res = run_cold_wave_incident_optimization(venue=venue, guests=guests, previous_assignments=prev)

    assert res.solver_status == "OPTIMAL"
    assert res.validation_report is not None and res.validation_report.is_hard_valid is True
    assert res.plan is not None
    by_guest = {a.guest_id: a.table_id for a in res.plan.assignments}
    assert by_guest["C1_A"] == "T_WEST"
    assert by_guest["C1_B"] == "T_WEST"
    assert by_guest["C2_A"] == by_guest["C2_B"]
    assert by_guest["C2_A"] != by_guest["E_PIN"]
    assert by_guest["E_PIN"] == "T_NEUT"


def test_joint_contention_returns_infeasible_with_no_plan():
    # Two separate 3-guest companion groups + external pinned guest on T_WEST
    # Only T_WEST & T_EAST have cap=4, T_NEUT=4, T_LAWN=UNAVAILABLE -> 4+4+4 capacity for 3 tables,
    # Wait: make wheelchair slot contention across 2 companion groups (only 1 accessible table in venue!)
    venue = Venue(
        venue_id="wc-contention",
        name="Contention Venue",
        zones=[
            VenueZone(zone_id="Z1", name="Warm Acc", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z2", name="Neutral", thermal_classification=ZoneType.SHELTERED_NEUTRAL),
        ],
        tables=[
            Table(
                table_id="T_ACC",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z1",
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T_STD",
                capacity=4,
                zone=ZoneType.SHELTERED_NEUTRAL,
                zone_id="Z2",
                wheelchair_accessible=False,
            ),
        ],
    )
    # 3-person companion group + 2 external pinned guests on T_ACC -> 3 + 2 = 5 > cap 4 when pin override disabled!
    guests = [
        Guest(guest_id="A", name="A", companion_group_id="CG1", wheelchair_required=True),
        Guest(guest_id="B", name="B", companion_group_id="CG1"),
        Guest(guest_id="C", name="C", companion_group_id="CG1"),
        Guest(guest_id="E1", name="E1", preferences=SeatingPreference(pinned_table_id="T_ACC")),
        Guest(guest_id="E2", name="E2", preferences=SeatingPreference(pinned_table_id="T_ACC")),
    ]
    res = run_cold_wave_incident_optimization(
        venue=venue,
        guests=guests,
        allow_pin_override=False,
    )
    assert res.solver_status == "INFEASIBLE"
    assert res.validation_status == ValidationStatus.INFEASIBLE
    assert res.plan is None


def test_pin_preservation_justified_override_and_no_comfort_override():
    # (A) No unnecessary pin override for comfort preference:
    # Pinned STANDARD guest sits at T_WARM (only warm table). A PREFERS_SHELTERED guest must NOT evict pinned guest!
    venue_comfort = Venue(
        venue_id="no-comfort-ovr",
        name="Comfort Pin Guard",
        zones=[
            VenueZone(zone_id="Z_W", name="Warm", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z_C", name="Cold", thermal_classification=ZoneType.COLD_DRAUGHT),
        ],
        tables=[
            Table(table_id="T_W", capacity=1, zone=ZoneType.WARM_HEATED, zone_id="Z_W", has_heating_shelter=True),
            Table(table_id="T_C", capacity=2, zone=ZoneType.COLD_DRAUGHT, zone_id="Z_C", draught_exposed=True),
        ],
    )
    guests_comfort = [
        Guest(
            guest_id="PIN_STD",
            name="Pinned Standard",
            comfort_requirement=ComfortRequirement.STANDARD,
            preferences=SeatingPreference(pinned_table_id="T_W"),
        ),
        Guest(
            guest_id="SH_GUEST",
            name="Prefers Sheltered",
            comfort_requirement=ComfortRequirement.PREFERS_SHELTERED,
        ),
    ]
    res_no_ovr = run_cold_wave_incident_optimization(venue=venue_comfort, guests=guests_comfort)
    assert res_no_ovr.solver_status == "OPTIMAL"
    assert res_no_ovr.pin_override_count == 0
    assert res_no_ovr.overridden_pins == []
    by_guest_c = {a.guest_id: a.table_id for a in res_no_ovr.plan.assignments}  # type: ignore[union-attr]
    assert by_guest_c["PIN_STD"] == "T_W"

    # (B) Justified Stage 2 pin override when REQUIRES_WARM protection needs that warm seat!
    guests_req = [
        guests_comfort[0],
        Guest(
            guest_id="REQ_GUEST",
            name="Requires Warm",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
        ),
    ]
    res_ovr = run_cold_wave_incident_optimization(
        venue=venue_comfort,
        guests=guests_req,
        previous_assignments={"PIN_STD": "T_W", "REQ_GUEST": "T_C"},
    )
    assert res_ovr.solver_status == "OPTIMAL"
    assert res_ovr.unprotected_count == 0
    assert res_ovr.pin_override_count == 1
    assert len(res_ovr.overridden_pins) == 1
    rec = res_ovr.overridden_pins[0]
    assert rec.guest_id == "PIN_STD"
    assert rec.pinned_table_id == "T_W"
    assert rec.assigned_table_id == "T_C"
    assert "Stage 2 overridden" in rec.reason


def test_stage3_weighted_movement_minimization():
    # T_EAST failed with capacity shortage forcing 1 guest from T_WEST to make room; VIP & PROTECTED have higher churn weight than STANDARD
    venue = _build_two_wing_venue(east_state=ZoneOperationalState.UNAVAILABLE)
    # T_WEST cap=4 currently holds VIP_W, ELD_W, STD_W1, STD_W2. V_IN needs a warm seat in T_WEST.
    guests = [
        Guest(guest_id="VIP_W", name="VIP West", vip=True),
        Guest(guest_id="ELD_W", name="Elder West", elderly=True),
        Guest(guest_id="STD_W1", name="Std West", comfort_requirement=ComfortRequirement.STANDARD),
        Guest(guest_id="V_IN", name="Protected Evac", comfort_requirement=ComfortRequirement.REQUIRES_WARM),
        Guest(guest_id="STD_W2", name="Std West 2", comfort_requirement=ComfortRequirement.STANDARD),
    ]
    # Note T_WEST holds 4 guests, so one of {VIP_W, ELD_W, STD_W1, STD_W2} must move to T_NEUT to seat V_IN at T_WEST
    prev = {
        "VIP_W": "T_WEST",
        "ELD_W": "T_WEST",
        "STD_W1": "T_WEST",
        "STD_W2": "T_WEST",
        "V_IN": "T_EAST",
    }
    res = run_cold_wave_incident_optimization(venue=venue, guests=guests, previous_assignments=prev)
    assert res.solver_status == "OPTIMAL"
    assert res.unprotected_count == 0
    assert res.weighted_movement_cost == 30.0  # V_IN (20) + exactly one STANDARD (10)
    by_guest = {a.guest_id: a.table_id for a in res.plan.assignments}  # type: ignore[union-attr]
    assert by_guest["V_IN"] == "T_WEST"
    assert by_guest["VIP_W"] == "T_WEST"
    assert by_guest["ELD_W"] == "T_WEST"


def test_solver_status_paths_feasible_unknown_and_timeout():
    venue = _build_two_wing_venue(east_state=ZoneOperationalState.HEATER_FAILURE)
    guests = [
        Guest(
            guest_id="G1",
            name="G1",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            preferences=SeatingPreference(pinned_table_id="T_EAST"),
        ),
        Guest(guest_id="G2", name="G2", comfort_requirement=ComfortRequirement.STANDARD),
    ]
    prev = {"G1": "T_EAST", "G2": "T_WEST"}

    class FakeSolver:
        def __init__(self, obj_val: float, vals: dict):
            self.objective_value = obj_val
            self._vals = vals

        def value(self, var):
            name = var.name
            for (gid, tid), v in self._vals.items():
                if name == f"cw_x_{gid}_{tid}":
                    return v
            return 0

    def _witness_dict(m):
        return m

    # Case 1: Stage 1 UNKNOWN -> aborts without plan
    with patch(
        "app.optimizer.cpsat_solver._solve_cp_stage",
        return_value=(cp_model.UNKNOWN, "UNKNOWN", FakeSolver(0, {})),
    ):
        res_u1 = run_cold_wave_incident_optimization(venue=venue, guests=guests, previous_assignments=prev)
    assert res_u1.solver_status == "UNKNOWN"
    assert res_u1.validation_status == ValidationStatus.SOLVER_TIMEOUT_OR_UNKNOWN
    assert res_u1.is_optimal_proven is False
    assert res_u1.plan is None

    # Case 2: Stage 1 FEASIBLE -> stops right after Stage 1, never proceeds to Stage 2
    s1_vals = {("G1", "T_WEST"): 1, ("G2", "T_WEST"): 1}
    calls = []

    def fake_stage1_feasible(model, tl, nw, ng):
        calls.append(len(calls) + 1)
        return cp_model.FEASIBLE, "FEASIBLE", FakeSolver(0.0, _witness_dict(s1_vals))

    with patch("app.optimizer.cpsat_solver._solve_cp_stage", side_effect=fake_stage1_feasible):
        res_f1 = run_cold_wave_incident_optimization(venue=venue, guests=guests, previous_assignments=prev)
    assert calls == [1]
    assert res_f1.solver_status == "FEASIBLE"
    assert res_f1.is_optimal_proven is False
    assert res_f1.plan is not None
    assert "stage2" not in res_f1.stage_statuses

    # Case 3: Stage 1 OPTIMAL, Stage 2 OPTIMAL, Stage 3 UNKNOWN -> returns Stage 2 optimal witness as FEASIBLE
    stage2_vals = {("G1", "T_WEST"): 1, ("G2", "T_NEUT"): 1}
    seq = iter(
        [
            (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(0.0, s1_vals)),
            (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(1.0, stage2_vals)),
            (cp_model.UNKNOWN, "UNKNOWN", FakeSolver(0.0, {})),
        ]
    )
    with patch("app.optimizer.cpsat_solver._solve_cp_stage", side_effect=lambda *a: next(seq)):
        res_u3 = run_cold_wave_incident_optimization(venue=venue, guests=guests, previous_assignments=prev)
    assert res_u3.solver_status == "FEASIBLE"
    assert res_u3.is_optimal_proven is False
    assert res_u3.stage_statuses == {"stage1": "OPTIMAL", "stage2": "OPTIMAL", "stage3": "UNKNOWN"}
    by_guest_u3 = {a.guest_id: a.table_id for a in res_u3.plan.assignments}  # type: ignore[union-attr]
    assert by_guest_u3 == {"G1": "T_WEST", "G2": "T_NEUT"}


def test_independent_validator_catches_corrupted_cold_wave_assignments_and_has_no_optimizer_imports():
    import ast

    validator_src = (
        Path(__file__).resolve().parents[1] / "app" / "services" / "validator.py"
    ).read_text(encoding="utf-8")
    tree = ast.parse(validator_src)
    imported_modules = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported_modules.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported_modules.append(node.module)
    assert not any(m.startswith("app.optimizer") or m.startswith("ortools") for m in imported_modules)

    venue = _build_two_wing_venue(lawn_state=ZoneOperationalState.UNAVAILABLE)
    guests = [
        Guest(guest_id="C1", name="Comp 1", companion_group_id="CG", wheelchair_required=True),
        Guest(guest_id="C2", name="Comp 2", companion_group_id="CG"),
        Guest(guest_id="PIN1", name="Pinned", preferences=SeatingPreference(pinned_table_id="T_EAST")),
        Guest(guest_id="I1", name="Incompat 1", incompatible_guest_ids=["I2"]),
        Guest(guest_id="I2", name="Incompat 2"),
        Guest(guest_id="W_EXTRA", name="Extra WC", wheelchair_required=True),
    ]
    # Deliberately invalid map violating: UNAVAILABLE zone, companion split, unauthorized pin override,
    # wheelchair slot limit (>1 on T_NEUT), incompatible pair together, and table capacity (>4 on T_NEUT)
    corrupted = {
        "C1": "T_LAWN",  # UNAVAILABLE + non-wheelchair-accessible!
        "C2": "T_NEUT",  # Split CG!
        "PIN1": "T_NEUT",  # Unauthorized pin override!
        "I1": "T_NEUT",
        "I2": "T_NEUT",  # Incompatible pair together + T_NEUT now has 5 guests (>4)!
        "W_EXTRA": "T_NEUT",
    }
    report = validate_cold_wave_plan(
        venue=venue,
        guests=guests,
        guest_table_map=corrupted,
        overridden_pins=[
            PinOverrideRecord(
                guest_id="OTHER",
                guest_name="Wrong",
                pinned_table_id="T_EAST",
                assigned_table_id="T_NEUT",
                reason="mismatch",
            )
        ],
    )
    assert report.is_hard_valid is False
    assert report.status == ValidationStatus.INVALID_HARD_CONSTRAINTS
    codes = {v.code for v in report.hard_violations}
    assert "UNAVAILABLE_ZONE_ASSIGNMENT" in codes
    assert "WHEELCHAIR_AT_INACCESSIBLE_TABLE" in codes
    assert "COMPANION_GROUP_SPLIT" in codes
    assert "PINNED_TABLE_VIOLATED" in codes
    assert "INCOMPATIBLE_PAIR_TOGETHER" in codes
    assert "TABLE_CAPACITY_EXCEEDED" in codes

    # Also explicitly trigger WHEELCHAIR_TABLE_LIMIT_EXCEEDED on accessible T_WEST (max_wheelchairs=1)
    wc_pair = [
        Guest(guest_id="W1", name="WC 1", wheelchair_required=True),
        Guest(guest_id="W2", name="WC 2", wheelchair_required=True),
    ]
    wc_rep = validate_cold_wave_plan(venue=venue, guests=wc_pair, guest_table_map={"W1": "T_WEST", "W2": "T_WEST"})
    assert any(v.code == "WHEELCHAIR_TABLE_LIMIT_EXCEEDED" for v in wc_rep.hard_violations)


def test_companion_group_pin_in_unavailable_zone_override_and_disabled():
    venue = _build_two_wing_venue(east_state=ZoneOperationalState.UNAVAILABLE)
    guests = [
        Guest(
            guest_id="CG_A",
            name="Nani Pinned",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            companion_group_id="CG1",
            preferences=SeatingPreference(pinned_table_id="T_EAST"),
        ),
        Guest(
            guest_id="CG_B",
            name="Carer",
            companion_group_id="CG1",
        ),
    ]
    prev = {"CG_A": "T_EAST", "CG_B": "T_EAST"}

    # With override disabled: infeasible, no silent override, no mutation of guest pin
    res_no = run_cold_wave_incident_optimization(
        venue=venue,
        guests=guests,
        previous_assignments=prev,
        allow_pin_override=False,
    )
    assert res_no.solver_status == "INFEASIBLE"
    assert res_no.validation_status == ValidationStatus.INFEASIBLE
    assert res_no.plan is None
    assert guests[0].preferences.pinned_table_id == "T_EAST"

    # With override enabled: reaches Stage 2, overrides CG_A's pin, keeps companions together at T_WEST
    res_yes = run_cold_wave_incident_optimization(
        venue=venue,
        guests=guests,
        previous_assignments=prev,
        allow_pin_override=True,
    )
    assert res_yes.solver_status == "OPTIMAL"
    assert res_yes.is_optimal_proven is True
    assert res_yes.validation_report is not None and res_yes.validation_report.is_hard_valid is True
    assert res_yes.unprotected_count == 0
    assert res_yes.pin_override_count == 1
    assert len(res_yes.overridden_pins) == 1
    ovr = res_yes.overridden_pins[0]
    assert ovr.guest_id == "CG_A"
    assert ovr.pinned_table_id == "T_EAST"
    assert ovr.assigned_table_id == "T_WEST"
    assert "UNAVAILABLE" in ovr.reason
    by_guest = {a.guest_id: a.table_id for a in res_yes.plan.assignments}  # type: ignore[union-attr]
    assert by_guest == {"CG_A": "T_WEST", "CG_B": "T_WEST"}
    assert guests[0].preferences.pinned_table_id == "T_EAST"


def test_companion_group_pin_inaccessible_and_insufficient_wheelchair_slots():
    venue = Venue(
        venue_id="cg-wc-pin-venue",
        name="WC Pin Venue",
        zones=[
            VenueZone(zone_id="Z_NO_WC", name="No WC", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z_WC1", name="One WC", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z_WC2", name="Two WC", thermal_classification=ZoneType.WARM_HEATED),
        ],
        tables=[
            Table(
                table_id="T_NO_WC",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z_NO_WC",
                wheelchair_accessible=False,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T_WC1",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z_WC1",
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T_WC2",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z_WC2",
                wheelchair_accessible=True,
                max_wheelchairs=2,
                has_heating_shelter=True,
            ),
        ],
    )

    # Case A: Pinned at wheelchair-inaccessible table while companion needs wheelchair
    guests_inacc = [
        Guest(
            guest_id="A",
            name="A",
            companion_group_id="CG_INACC",
            preferences=SeatingPreference(pinned_table_id="T_NO_WC"),
        ),
        Guest(guest_id="B", name="B", companion_group_id="CG_INACC", wheelchair_required=True),
    ]
    res_inacc_off = run_cold_wave_incident_optimization(venue, guests_inacc, allow_pin_override=False)
    assert res_inacc_off.solver_status == "INFEASIBLE"
    assert res_inacc_off.plan is None

    res_inacc_on = run_cold_wave_incident_optimization(venue, guests_inacc, allow_pin_override=True)
    assert res_inacc_on.solver_status == "OPTIMAL"
    assert res_inacc_on.pin_override_count == 1
    assert res_inacc_on.validation_report is not None and res_inacc_on.validation_report.is_hard_valid is True
    by_g = {a.guest_id: a.table_id for a in res_inacc_on.plan.assignments}  # type: ignore[union-attr]
    assert by_g["A"] == by_g["B"]
    assert by_g["A"] in ("T_WC1", "T_WC2")

    # Case B: Pinned at T_WC1 (max_wheelchairs=1) while two wheelchair companions require max_wheelchairs>=2
    guests_slots = [
        Guest(
            guest_id="W1",
            name="W1",
            companion_group_id="CG_SLOTS",
            wheelchair_required=True,
            preferences=SeatingPreference(pinned_table_id="T_WC1"),
        ),
        Guest(guest_id="W2", name="W2", companion_group_id="CG_SLOTS", wheelchair_required=True),
    ]
    res_slots_off = run_cold_wave_incident_optimization(venue, guests_slots, allow_pin_override=False)
    assert res_slots_off.solver_status == "INFEASIBLE"
    assert res_slots_off.plan is None

    res_slots_on = run_cold_wave_incident_optimization(venue, guests_slots, allow_pin_override=True)
    assert res_slots_on.solver_status == "OPTIMAL"
    assert res_slots_on.pin_override_count == 1
    by_slots = {a.guest_id: a.table_id for a in res_slots_on.plan.assignments}  # type: ignore[union-attr]
    assert by_slots == {"W1": "T_WC2", "W2": "T_WC2"}


def test_validator_pin_override_record_strict_consistency():
    venue = _build_two_wing_venue()
    guests = [
        Guest(
            guest_id="PIN_G",
            name="Pinned Guest",
            preferences=SeatingPreference(pinned_table_id="T_EAST"),
        ),
        Guest(guest_id="STD_G", name="Unpinned Guest"),
    ]

    # Pydantic model-level guards on empty/non-alphanumeric reason and identical tables
    with pytest.raises(ValidationError):
        PinOverrideRecord(
            guest_id="PIN_G",
            guest_name="Pinned Guest",
            pinned_table_id="T_EAST",
            assigned_table_id="T_WEST",
            reason="   ",
        )
    with pytest.raises(ValidationError):
        PinOverrideRecord(
            guest_id="PIN_G",
            guest_name="Pinned Guest",
            pinned_table_id="T_EAST",
            assigned_table_id="T_WEST",
            reason="---",
        )
    with pytest.raises(ValidationError):
        PinOverrideRecord(
            guest_id="PIN_G",
            guest_name="Pinned Guest",
            pinned_table_id="T_EAST",
            assigned_table_id="T_EAST",
            reason="Same table",
        )

    valid_moved = {"PIN_G": "T_WEST", "STD_G": "T_NEUT"}
    valid_rec = PinOverrideRecord(
        guest_id="PIN_G",
        guest_name="Pinned Guest",
        pinned_table_id="T_EAST",
        assigned_table_id="T_WEST",
        reason="Evacuated to free warm capacity.",
    )

    # 1. Valid override record passes hard validation
    rep_ok = validate_cold_wave_plan(venue, guests, valid_moved, overridden_pins=[valid_rec])
    assert rep_ok.is_hard_valid is True
    assert rep_ok.status == ValidationStatus.VALID_WITH_SOFT_VIOLATIONS
    assert any(pv.code == "PIN_OVERRIDE_AUTHORIZED" for pv in rep_ok.preference_violations)

    # 2. Missing record for a broken pin
    rep_missing = validate_cold_wave_plan(venue, guests, valid_moved, overridden_pins=[])
    assert rep_missing.is_hard_valid is False
    assert any(hv.code == "PINNED_TABLE_VIOLATED" for hv in rep_missing.hard_violations)

    # 3. Forged extra override for an unpinned guest
    forged_unpinned = PinOverrideRecord(
        guest_id="STD_G",
        guest_name="Unpinned Guest",
        pinned_table_id="T_EAST",
        assigned_table_id="T_NEUT",
        reason="Fabricated record",
    )
    rep_unpinned = validate_cold_wave_plan(
        venue, guests, valid_moved, overridden_pins=[valid_rec, forged_unpinned]
    )
    assert rep_unpinned.is_hard_valid is False
    assert any(hv.code == "INVALID_PIN_OVERRIDE_RECORD" for hv in rep_unpinned.hard_violations)

    # 4. Override record for a pinned guest who stayed at their pinned table
    stayed_map = {"PIN_G": "T_EAST", "STD_G": "T_NEUT"}
    stale_unmoved = PinOverrideRecord.model_construct(
        guest_id="PIN_G",
        guest_name="Pinned Guest",
        pinned_table_id="T_EAST",
        assigned_table_id="T_WEST",
        reason="Claimed move when guest stayed put",
    )
    rep_unmoved = validate_cold_wave_plan(venue, guests, stayed_map, overridden_pins=[stale_unmoved])
    assert rep_unmoved.is_hard_valid is False
    assert any(hv.code == "INVALID_PIN_OVERRIDE_RECORD" for hv in rep_unmoved.hard_violations)

    # 5. Empty reason constructed bypassing Pydantic validator
    empty_reason_rec = PinOverrideRecord.model_construct(
        guest_id="PIN_G",
        guest_name="Pinned Guest",
        pinned_table_id="T_EAST",
        assigned_table_id="T_WEST",
        reason="",
    )
    rep_empty_reason = validate_cold_wave_plan(venue, guests, valid_moved, overridden_pins=[empty_reason_rec])
    assert rep_empty_reason.is_hard_valid is False
    assert any(hv.code == "INVALID_PIN_OVERRIDE_RECORD" for hv in rep_empty_reason.hard_violations)

    # 6. Unknown guest record
    unknown_guest_rec = PinOverrideRecord(
        guest_id="GHOST",
        guest_name="Ghost",
        pinned_table_id="T_EAST",
        assigned_table_id="T_WEST",
        reason="Unknown guest",
    )
    rep_unknown = validate_cold_wave_plan(
        venue, guests, valid_moved, overridden_pins=[valid_rec, unknown_guest_rec]
    )
    assert rep_unknown.is_hard_valid is False
    assert any(hv.code == "INVALID_PIN_OVERRIDE_RECORD" for hv in rep_unknown.hard_violations)

    # 7. Wrong original pin
    wrong_pin_rec = PinOverrideRecord(
        guest_id="PIN_G",
        guest_name="Pinned Guest",
        pinned_table_id="T_LAWN",
        assigned_table_id="T_WEST",
        reason="Wrong original table",
    )
    rep_wrong_pin = validate_cold_wave_plan(venue, guests, valid_moved, overridden_pins=[wrong_pin_rec])
    assert rep_wrong_pin.is_hard_valid is False
    assert any(hv.code == "INVALID_PIN_OVERRIDE_RECORD" for hv in rep_wrong_pin.hard_violations)

    # 8. Wrong assigned table
    wrong_assigned_rec = PinOverrideRecord(
        guest_id="PIN_G",
        guest_name="Pinned Guest",
        pinned_table_id="T_EAST",
        assigned_table_id="T_LAWN",
        reason="Wrong target table",
    )
    rep_wrong_dest = validate_cold_wave_plan(venue, guests, valid_moved, overridden_pins=[wrong_assigned_rec])
    assert rep_wrong_dest.is_hard_valid is False
    assert any(hv.code == "INVALID_PIN_OVERRIDE_RECORD" for hv in rep_wrong_dest.hard_violations)

    # 9. Duplicate override records
    rep_dup = validate_cold_wave_plan(venue, guests, valid_moved, overridden_pins=[valid_rec, valid_rec])
    assert rep_dup.is_hard_valid is False
    assert any(hv.code == "DUPLICATE_PIN_OVERRIDE_RECORD" for hv in rep_dup.hard_violations)


def test_custom_objective_weights_control_stage4_without_altering_protection():
    # Two remaining exposed/degraded options tie on Stage 1-3, differing only in Stage 4 penalty weights.
    venue = Venue(
        venue_id="custom-weights",
        name="Weights Hall",
        zones=[
            VenueZone(
                zone_id="Z_DEG",
                name="Degraded Warm",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.REDUCED_HEATING,
            ),
            VenueZone(
                zone_id="Z_EXP",
                name="Failed Exposed",
                thermal_classification=ZoneType.COLD_DRAUGHT,
                operational_state=ZoneOperationalState.HEATER_FAILURE,
            ),
        ],
        tables=[
            Table(table_id="T_DEG", capacity=1, zone=ZoneType.WARM_HEATED, zone_id="Z_DEG", has_heating_shelter=True),
            Table(table_id="T_EXP", capacity=1, zone=ZoneType.COLD_DRAUGHT, zone_id="Z_EXP", draught_exposed=True),
        ],
    )
    # PREFERS_SHELTERED guest chooses between T_DEG (degraded) and T_EXP (heater failure + exposed):
    guests = [
        Guest(guest_id="SH", name="Sheltered Pref", comfort_requirement=ComfortRequirement.PREFERS_SHELTERED),
        Guest(guest_id="ST", name="Standard", comfort_requirement=ComfortRequirement.STANDARD),
    ]

    # Default weights: T_DEG = -15 > T_EXP = -45 => SH prefers T_DEG
    res_def = run_cold_wave_incident_optimization(venue, guests)
    assert res_def.solver_status == "OPTIMAL"
    assert res_def.unprotected_count == 0
    assert {a.guest_id: a.table_id for a in res_def.plan.assignments}["SH"] == "T_DEG"  # type: ignore[union-attr]

    # Custom weights reversing preference: heavy degraded penalty vs mild heater_failure_exposed penalty
    custom_w = ObjectiveWeights(
        prefers_sheltered_degraded_penalty=-100,
        prefers_sheltered_heater_failure_exposed_penalty=-5,
        prefers_sheltered_exposed_penalty=-20,
        cold_sensitive_degraded_heat_penalty=-200,
        unprotected_exposed_fallback_penalty=-250,
    )
    res_cust = run_cold_wave_incident_optimization(venue, guests, weights=custom_w)
    assert res_cust.solver_status == "OPTIMAL"
    assert res_cust.unprotected_count == 0  # Protection classification invariant to weights
    assert res_cust.comfort_objective_value == -5.0
    assert {a.guest_id: a.table_id for a in res_cust.plan.assignments}["SH"] == "T_EXP"  # type: ignore[union-attr]

    # Verify COLD_SENSITIVE classification outcome remains DEGRADED_FALLBACK regardless of custom penalty
    g_cs = Guest(guest_id="CS", name="CS", comfort_requirement=ComfortRequirement.COLD_SENSITIVE)
    assert evaluate_table_comfort_outcome(g_cs, venue.tables[0], venue.zones[0], weights=custom_w) == (
        "DEGRADED_FALLBACK",
        -200,
    )


def test_cold_wave_validator_prefer_warm_seating_satisfied_and_unmet():
    venue_normal = _build_two_wing_venue()
    venue_failed = _build_two_wing_venue(east_state=ZoneOperationalState.HEATER_FAILURE)
    g = Guest(
        guest_id="PW1",
        name="Warm Seeker",
        preferences=SeatingPreference(prefer_warm_seating=True),
    )

    rep_ok = validate_cold_wave_plan(venue_normal, [g], {"PW1": "T_EAST"})
    assert rep_ok.is_hard_valid is True
    assert not any(v.code == "WARM_SEATING_PREFERENCE_UNMET" for v in rep_ok.preference_violations)

    # Neutral table -> unmet soft preference, still hard-valid
    rep_neut = validate_cold_wave_plan(venue_normal, [g], {"PW1": "T_NEUT"})
    assert rep_neut.is_hard_valid is True
    assert rep_neut.status == ValidationStatus.VALID_WITH_SOFT_VIOLATIONS
    assert any(v.code == "WARM_SEATING_PREFERENCE_UNMET" for v in rep_neut.preference_violations)

    # Heated table experiencing HEATER_FAILURE -> unmet soft preference, still hard-valid
    rep_fail = validate_cold_wave_plan(venue_failed, [g], {"PW1": "T_EAST"})
    assert rep_fail.is_hard_valid is True
    assert any(v.code == "WARM_SEATING_PREFERENCE_UNMET" for v in rep_fail.preference_violations)


def test_stage_time_budget_floor_and_remaining_cap_and_all_status_fallbacks():
    venue = _build_two_wing_venue(east_state=ZoneOperationalState.HEATER_FAILURE)
    guests = [
        Guest(
            guest_id="G1",
            name="G1",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            preferences=SeatingPreference(pinned_table_id="T_EAST"),
        ),
        Guest(guest_id="G2", name="G2", elderly=True),
    ]
    prev = {"G1": "T_EAST", "G2": "T_WEST"}

    class FakeSolver:
        def __init__(self, obj_val: float, vals: dict):
            self.objective_value = obj_val
            self._vals = vals

        def value(self, var):
            return self._vals.get(var.name, 0)

    w1 = {"cw_x_G1_T_WEST": 1, "cw_x_G2_T_WEST": 1}
    w2 = {"cw_x_G1_T_WEST": 1, "cw_x_G2_T_NEUT": 1}

    # Check exact stage budget splits (5.0s -> >=0.15s per stage, 0.6s -> 0.15s floor without overshoot, 0.1s -> capped by remaining)
    recorded_budgets = []

    def capture_optimal(model, tl, nw, ng):
        recorded_budgets.append(tl)
        return cp_model.OPTIMAL, "OPTIMAL", FakeSolver(0.0, w1)

    with patch("app.optimizer.cpsat_solver._solve_cp_stage", side_effect=capture_optimal):
        run_cold_wave_incident_optimization(venue, guests, prev, time_limit_seconds=5.0)
    assert len(recorded_budgets) == 4
    assert recorded_budgets[0] == pytest.approx(1.5, abs=0.05)
    assert recorded_budgets[1] == pytest.approx(1.0, abs=0.05)
    assert recorded_budgets[2] == pytest.approx(1.5, abs=0.05)
    assert recorded_budgets[3] >= 0.15

    recorded_budgets.clear()
    with patch("app.optimizer.cpsat_solver._solve_cp_stage", side_effect=capture_optimal):
        run_cold_wave_incident_optimization(venue, guests, prev, time_limit_seconds=0.6)
    assert all(0.149 <= b <= 0.61 for b in recorded_budgets[:3])
    assert recorded_budgets[1] == pytest.approx(0.15, abs=0.02)

    recorded_budgets.clear()
    with patch("app.optimizer.cpsat_solver._solve_cp_stage", side_effect=capture_optimal):
        run_cold_wave_incident_optimization(venue, guests, prev, time_limit_seconds=0.1)
    assert all(b <= 0.105 for b in recorded_budgets)

    # MODEL_INVALID on Stage 1
    with patch(
        "app.optimizer.cpsat_solver._solve_cp_stage",
        return_value=(cp_model.MODEL_INVALID, "MODEL_INVALID", FakeSolver(0.0, {})),
    ):
        res_mi = run_cold_wave_incident_optimization(venue, guests, prev)
    assert res_mi.solver_status == "MODEL_INVALID"
    assert res_mi.validation_status == ValidationStatus.SOLVER_TIMEOUT_OR_UNKNOWN
    assert res_mi.is_optimal_proven is False
    assert res_mi.plan is None

    # Stage 2 FEASIBLE, Stage 2 UNKNOWN, Stage 3 FEASIBLE, Stage 4 FEASIBLE, Stage 4 UNKNOWN, Stage 4 INFEASIBLE
    status_sequences = [
        (
            [(cp_model.OPTIMAL, "OPTIMAL", FakeSolver(0.0, w1)), (cp_model.FEASIBLE, "FEASIBLE", FakeSolver(1.0, w2))],
            {"stage1": "OPTIMAL", "stage2": "FEASIBLE"},
            {"G1": "T_WEST", "G2": "T_NEUT"},
            None,
        ),
        (
            [(cp_model.OPTIMAL, "OPTIMAL", FakeSolver(0.0, w1)), (cp_model.UNKNOWN, "UNKNOWN", FakeSolver(0.0, {}))],
            {"stage1": "OPTIMAL", "stage2": "UNKNOWN"},
            {"G1": "T_WEST", "G2": "T_WEST"},
            None,
        ),
        (
            [
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(0.0, w1)),
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(1.0, w1)),
                (cp_model.FEASIBLE, "FEASIBLE", FakeSolver(0.0, w2)),
            ],
            {"stage1": "OPTIMAL", "stage2": "OPTIMAL", "stage3": "FEASIBLE"},
            {"G1": "T_WEST", "G2": "T_NEUT"},
            None,
        ),
        (
            [
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(0.0, w1)),
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(1.0, w1)),
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(20.0, w1)),
                (cp_model.FEASIBLE, "FEASIBLE", FakeSolver(25.0, w2)),
            ],
            {"stage1": "OPTIMAL", "stage2": "OPTIMAL", "stage3": "OPTIMAL", "stage4": "FEASIBLE"},
            {"G1": "T_WEST", "G2": "T_NEUT"},
            25.0,
        ),
        (
            [
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(0.0, w1)),
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(1.0, w1)),
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(20.0, w1)),
                (cp_model.UNKNOWN, "UNKNOWN", FakeSolver(0.0, {})),
            ],
            {"stage1": "OPTIMAL", "stage2": "OPTIMAL", "stage3": "OPTIMAL", "stage4": "UNKNOWN"},
            {"G1": "T_WEST", "G2": "T_WEST"},
            None,
        ),
        (
            [
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(0.0, w1)),
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(1.0, w1)),
                (cp_model.OPTIMAL, "OPTIMAL", FakeSolver(20.0, w1)),
                (cp_model.INFEASIBLE, "INFEASIBLE", FakeSolver(0.0, {})),
            ],
            {"stage1": "OPTIMAL", "stage2": "OPTIMAL", "stage3": "OPTIMAL", "stage4": "INFEASIBLE"},
            {"G1": "T_WEST", "G2": "T_WEST"},
            None,
        ),
    ]
    for seq_list, exp_stages, exp_map, exp_comfort in status_sequences:
        seq_iter = iter(seq_list)
        with patch("app.optimizer.cpsat_solver._solve_cp_stage", side_effect=lambda *a: next(seq_iter)):
            res_fb = run_cold_wave_incident_optimization(venue, guests, prev)
        assert res_fb.solver_status == "FEASIBLE"
        assert res_fb.is_optimal_proven is False
        assert res_fb.stage_statuses == exp_stages
        assert res_fb.comfort_objective_value == exp_comfort
        assert res_fb.validation_report is not None and res_fb.validation_report.is_hard_valid is True
        assert {a.guest_id: a.table_id for a in res_fb.plan.assignments} == exp_map  # type: ignore[union-attr]


def test_service_exposes_updated_guest_ids_without_mutation():
    venue = Venue(
        venue_id="upd-weight",
        name="Update Weight Hall",
        zones=[
            VenueZone(
                zone_id="Z_FAIL",
                name="Failed Wing",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.UNAVAILABLE,
            ),
            VenueZone(zone_id="Z_WARM", name="Healthy Wing", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z_NEUT", name="Neutral", thermal_classification=ZoneType.SHELTERED_NEUTRAL),
        ],
        tables=[
            Table(table_id="T_FAIL", capacity=2, zone=ZoneType.WARM_HEATED, zone_id="Z_FAIL", has_heating_shelter=True),
            Table(table_id="T_WARM", capacity=2, zone=ZoneType.WARM_HEATED, zone_id="Z_WARM", has_heating_shelter=True),
            Table(table_id="T_NEUT", capacity=2, zone=ZoneType.SHELTERED_NEUTRAL, zone_id="Z_NEUT"),
        ],
    )
    guests = [
        Guest(guest_id="S_UPD", name="Updated Std"),
        Guest(guest_id="S_STATIC", name="Static Std"),
        Guest(guest_id="V_IN", name="Protected Incoming", comfort_requirement=ComfortRequirement.REQUIRES_WARM),
    ]
    prev = {"S_UPD": "T_WARM", "S_STATIC": "T_WARM", "V_IN": "T_FAIL"}
    caller_updated = {"S_UPD"}

    res = run_cold_wave_incident_optimization(
        venue=venue,
        guests=guests,
        previous_assignments=prev,
        updated_guest_ids=caller_updated,
    )
    assert caller_updated == {"S_UPD"}
    assert res.solver_status == "OPTIMAL"
    assert res.unprotected_count == 0
    assert res.weighted_movement_cost == 21.0  # V_IN (20) + S_UPD (1)
    by_g = {a.guest_id: a.table_id for a in res.plan.assignments}  # type: ignore[union-attr]
    assert by_g == {"V_IN": "T_WARM", "S_STATIC": "T_WARM", "S_UPD": "T_NEUT"}


def test_stage1_competing_total_unprotected_strictly_beats_requires_warm_count():
    venue = Venue(
        venue_id="s1-compete",
        name="Competing Objectives Hall",
        zones=[
            VenueZone(zone_id="Z_W", name="Warm", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z_C", name="Cold", thermal_classification=ZoneType.COLD_DRAUGHT),
        ],
        tables=[
            Table(table_id="T_W", capacity=2, zone=ZoneType.WARM_HEATED, zone_id="Z_W", has_heating_shelter=True),
            Table(table_id="T_C", capacity=4, zone=ZoneType.COLD_DRAUGHT, zone_id="Z_C", draught_exposed=True),
        ],
    )
    guests = [
        Guest(
            guest_id="REQ_SOLO",
            name="Requires Warm",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            incompatible_guest_ids=["CS1", "CS2"],
        ),
        Guest(guest_id="CS1", name="Cold Sens 1", comfort_requirement=ComfortRequirement.COLD_SENSITIVE),
        Guest(guest_id="CS2", name="Cold Sens 2", comfort_requirement=ComfortRequirement.COLD_SENSITIVE),
    ]
    res = run_cold_wave_incident_optimization(venue, guests)
    assert res.solver_status == "OPTIMAL"
    assert res.is_optimal_proven is True
    assert res.unprotected_count == 1
    assert res.requires_warm_unprotected_count == 1
    assert res.cold_sensitive_unprotected_count == 0
    assert {a.guest_id: a.table_id for a in res.plan.assignments} == {  # type: ignore[union-attr]
        "CS1": "T_W",
        "CS2": "T_W",
        "REQ_SOLO": "T_C",
    }


def test_external_incompatible_pinned_guest_vs_companion_group():
    venue = Venue(
        venue_id="ext-incompat-pin",
        name="Ext Incompat Venue",
        zones=[
            VenueZone(zone_id="Z1", name="Z1", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z2", name="Z2", thermal_classification=ZoneType.WARM_HEATED),
        ],
        tables=[
            Table(
                table_id="T1",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z1",
                wheelchair_accessible=True,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T2",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z2",
                wheelchair_accessible=False,
                has_heating_shelter=True,
            ),
        ],
    )
    guests = [
        Guest(guest_id="C1", name="Comp 1", companion_group_id="CG1", wheelchair_required=True),
        Guest(
            guest_id="C2",
            name="Comp 2",
            companion_group_id="CG1",
            incompatible_guest_ids=["EXT"],
        ),
        Guest(guest_id="EXT", name="External Pinned", preferences=SeatingPreference(pinned_table_id="T1")),
    ]

    res_off = run_cold_wave_incident_optimization(venue, guests, allow_pin_override=False)
    assert res_off.solver_status == "INFEASIBLE"
    assert res_off.plan is None

    res_on = run_cold_wave_incident_optimization(venue, guests, allow_pin_override=True)
    assert res_on.solver_status == "OPTIMAL"
    assert res_on.pin_override_count == 1
    assert res_on.overridden_pins[0].guest_id == "EXT"
    assert {a.guest_id: a.table_id for a in res_on.plan.assignments} == {  # type: ignore[union-attr]
        "C1": "T1",
        "C2": "T1",
        "EXT": "T2",
    }


def test_multiple_companion_groups_capacity_and_wheelchair_contention():
    venue = Venue(
        venue_id="multi-cg-wc",
        name="Multi CG WC Hall",
        zones=[
            VenueZone(zone_id="Z1", name="Warm 1", thermal_classification=ZoneType.WARM_HEATED),
            VenueZone(zone_id="Z2", name="Warm 2", thermal_classification=ZoneType.WARM_HEATED),
        ],
        tables=[
            Table(
                table_id="T1",
                capacity=3,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z1",
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T2",
                capacity=3,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z2",
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=True,
            ),
        ],
    )
    guests = [
        Guest(guest_id="A1", name="A1", companion_group_id="CG_A", wheelchair_required=True),
        Guest(guest_id="A2", name="A2", companion_group_id="CG_A"),
        Guest(guest_id="B1", name="B1", companion_group_id="CG_B", wheelchair_required=True),
        Guest(guest_id="B2", name="B2", companion_group_id="CG_B"),
        Guest(guest_id="SOLO_WC", name="Solo WC", wheelchair_required=True),
    ]
    # 3 wheelchair users across 2 tables with max_wheelchairs=1 each -> infeasible!
    res_infeas = run_cold_wave_incident_optimization(venue, guests)
    assert res_infeas.solver_status == "INFEASIBLE"
    assert res_infeas.plan is None

    # Remove SOLO_WC and add 2 standard guests: 2 companion groups of 2 (1 WC each) + 2 standard must split 3+3 cleanly
    guests_fit = guests[:4] + [
        Guest(guest_id="S1", name="Std 1"),
        Guest(guest_id="S2", name="Std 2"),
    ]
    res_fit = run_cold_wave_incident_optimization(venue, guests_fit)
    assert res_fit.solver_status == "OPTIMAL"
    assert res_fit.validation_report is not None and res_fit.validation_report.is_hard_valid is True
    by_g = {a.guest_id: a.table_id for a in res_fit.plan.assignments}  # type: ignore[union-attr]
    assert by_g["A1"] == by_g["A2"]
    assert by_g["B1"] == by_g["B2"]
    assert by_g["A1"] != by_g["B1"]


def test_stage4_cannot_worsen_stage1_stage2_or_stage3_objectives():
    venue = Venue(
        venue_id="lex-guard",
        name="Lex Lock Guard",
        zones=[
            VenueZone(zone_id="ZC", name="Cold", thermal_classification=ZoneType.COLD_DRAUGHT),
            VenueZone(zone_id="ZV", name="VIP Warm", thermal_classification=ZoneType.VIP_STAGE),
        ],
        tables=[
            Table(table_id="TC", capacity=4, zone=ZoneType.COLD_DRAUGHT, zone_id="ZC", draught_exposed=True),
            Table(table_id="TV", capacity=4, zone=ZoneType.VIP_STAGE, zone_id="ZV", has_heating_shelter=True),
        ],
    )
    # Guest has huge Stage 4 attraction to TV (vip, elderly, prefer_warm_seating, preferred_zones=[VIP_STAGE]),
    # yet stays at TC under BOTH Stage 2 pin lock and Stage 3 movement lock (since STANDARD needs no protection).
    g_pinned = Guest(
        guest_id="G_PIN",
        name="Pinned VIP",
        vip=True,
        elderly=True,
        comfort_requirement=ComfortRequirement.STANDARD,
        preferences=SeatingPreference(
            pinned_table_id="TC",
            prefer_warm_seating=True,
            preferred_zones=[ZoneType.VIP_STAGE],
        ),
    )
    res_pin = run_cold_wave_incident_optimization(venue, [g_pinned], previous_assignments={"G_PIN": "TC"})
    assert res_pin.pin_override_count == 0
    assert res_pin.weighted_movement_cost == 0.0
    assert res_pin.plan.assignments[0].table_id == "TC"  # type: ignore[union-attr]

    # Without pin, Stage 3 movement lock alone still prevents Stage 4 from moving previous assignment off TC
    g_unpinned = Guest(
        guest_id="G_MOVE_LOCK",
        name="Prev VIP",
        vip=True,
        elderly=True,
        comfort_requirement=ComfortRequirement.STANDARD,
        preferences=SeatingPreference(
            prefer_warm_seating=True,
            preferred_zones=[ZoneType.VIP_STAGE],
        ),
    )
    res_mv = run_cold_wave_incident_optimization(venue, [g_unpinned], previous_assignments={"G_MOVE_LOCK": "TC"})
    assert res_mv.weighted_movement_cost == 0.0
    assert res_mv.plan.assignments[0].table_id == "TC"  # type: ignore[union-attr]


def test_exhaustive_thermal_matrix_parity_and_coverage_violations():
    tier_tables = [
        Table(table_id="T_WARM", capacity=4, zone=ZoneType.WARM_HEATED, zone_id="Z", has_heating_shelter=True),
        Table(table_id="T_VIP", capacity=4, zone=ZoneType.VIP_STAGE, zone_id="Z", has_heating_shelter=False),
        Table(table_id="T_SHELT", capacity=4, zone=ZoneType.SHELTERED_NEUTRAL, zone_id="Z", has_heating_shelter=False),
        Table(
            table_id="T_EXPOSED_WARM",
            capacity=4,
            zone=ZoneType.WARM_HEATED,
            zone_id="Z",
            has_heating_shelter=True,
            draught_exposed=True,
        ),
        Table(table_id="T_COLD", capacity=4, zone=ZoneType.COLD_DRAUGHT, zone_id="Z", draught_exposed=True),
    ]
    for state in ZoneOperationalState:
        for tbl in tier_tables:
            for req in ComfortRequirement:
                guest = Guest(guest_id="G", name="G", comfort_requirement=req)
                zone = VenueZone(
                    zone_id="Z",
                    name="Z",
                    thermal_classification=tbl.zone,
                    operational_state=state,
                )
                outcome, _ = evaluate_table_comfort_outcome(guest, tbl, zone)
                venue = Venue(venue_id="m", name="m", zones=[zone], tables=[tbl.model_copy(deep=True)])
                if state == ZoneOperationalState.UNAVAILABLE:
                    assert outcome == "FORBIDDEN"
                    res_unavail = run_cold_wave_incident_optimization(venue, [guest])
                    assert res_unavail.solver_status == "INFEASIBLE"
                    rep_unavail = validate_cold_wave_plan(venue, [guest], {"G": tbl.table_id})
                    assert any(hv.code == "UNAVAILABLE_ZONE_ASSIGNMENT" for hv in rep_unavail.hard_violations)
                    continue

                res = run_cold_wave_incident_optimization(venue, [guest])
                assert res.plan is not None
                expected_unprot = 1 if outcome == "UNPROTECTED" else 0
                assert res.unprotected_count == expected_unprot
                col = collect_unprotected_guests(venue, [guest], {"G": tbl.table_id})
                assert len(col) == expected_unprot
                rep = validate_cold_wave_plan(venue, [guest], {"G": tbl.table_id})
                val_unprot = [pv for pv in rep.preference_violations if pv.code.startswith("UNPROTECTED_")]
                assert len(val_unprot) == expected_unprot

    # Independent validator catches UNASSIGNED_GUESTS, UNKNOWN_GUESTS_IN_PLAN, and UNKNOWN_TABLE_IN_PLAN
    v_cov = _build_two_wing_venue()
    g_cov = [Guest(guest_id="G1", name="One"), Guest(guest_id="G2", name="Two")]
    rep_cov = validate_cold_wave_plan(
        v_cov,
        g_cov,
        {"G1": "T_NON_EXISTENT", "INTRUDER": "T_EAST"},
    )
    assert rep_cov.is_hard_valid is False
    codes = {hv.code for hv in rep_cov.hard_violations}
    assert {"UNASSIGNED_GUESTS", "UNKNOWN_GUESTS_IN_PLAN", "UNKNOWN_TABLE_IN_PLAN"}.issubset(codes)

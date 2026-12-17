"""Tests for CP-SAT seating optimizer correctness, constraints, and edge states."""

from unittest.mock import patch

from app.models.api_schemas import SeatingOptimizeRequest
from app.models.domain import (
    Guest,
    SeatingPreference,
    Table,
    ValidationStatus,
    Venue,
    ZoneType,
)
from app.optimizer.cpsat_solver import SolverOutput
from app.services.seating_service import optimize_seating_plan


def test_sample_winter_wedding_optimizes_cleanly(sample_payload):
    req = SeatingOptimizeRequest(**sample_payload)
    res = optimize_seating_plan(req)

    assert res.solver_status in ("OPTIMAL", "FEASIBLE")
    assert res.validation_status in (ValidationStatus.VALID, ValidationStatus.VALID_WITH_SOFT_VIOLATIONS)
    assert res.validation_report is not None
    assert res.validation_report.is_hard_valid is True
    assert res.validation_report.hard_violation_count == 0
    assert res.plan is not None
    assert len(res.plan.assignments) == len(req.guests)

    by_guest = {a.guest_id: a.table_id for a in res.plan.assignments}
    table_map = {t.table_id: t for t in req.venue.tables}

    # Verify elderly guests avoid cold_draught T6 when heated capacity suffices
    for g in req.guests:
        if g.elderly:
            assert by_guest[g.guest_id] != "T6"
        if g.wheelchair_required:
            assert table_map[by_guest[g.guest_id]].wheelchair_accessible is True

    # Verify incompatible pairs separated
    assert by_guest["G03"] != by_guest["G15"]
    assert by_guest["G09"] != by_guest["G21"]
    assert by_guest["G29"] != by_guest["G35"]


def test_table_capacity_and_wheelchair_limits_enforced(small_venue: Venue):
    # 12 guests exact fit across 3 tables of cap 4; 2 wheelchair users -> max 1 at T_WARM and 1 at T_NEUTRAL
    guests = [
        Guest(guest_id="W1", name="Wheelchair 1", wheelchair_required=True, elderly=True),
        Guest(guest_id="W2", name="Wheelchair 2", wheelchair_required=True),
    ] + [Guest(guest_id=f"G{i}", name=f"Guest {i}") for i in range(3, 13)]

    res = optimize_seating_plan(SeatingOptimizeRequest(venue=small_venue, guests=guests))
    assert res.validation_report is not None
    assert res.validation_report.is_hard_valid is True
    assert res.plan is not None

    by_guest = {a.guest_id: a.table_id for a in res.plan.assignments}
    assert {by_guest["W1"], by_guest["W2"]} == {"T_WARM", "T_NEUTRAL"}
    for summary in res.plan.table_summaries:
        assert summary.assigned_count == 4


def test_elderly_warm_preference_respected_and_soft_violation_reported_when_full():
    venue = Venue(
        venue_id="v_eld",
        name="Small Tent",
        tables=[
            Table(
                table_id="T_WARM",
                capacity=2,
                zone=ZoneType.WARM_HEATED,
                has_heating_shelter=True,
                draught_exposed=False,
            ),
            Table(
                table_id="T_DRAUGHT",
                capacity=2,
                zone=ZoneType.COLD_DRAUGHT,
                has_heating_shelter=False,
                draught_exposed=True,
            ),
        ],
    )
    # 3 elderly guests > 2 warm seats: 2 must sit in T_WARM, 1 forced to T_DRAUGHT (soft violation, NOT infeasible!)
    guests = [
        Guest(guest_id="E1", name="Elder 1", elderly=True),
        Guest(guest_id="E2", name="Elder 2", elderly=True),
        Guest(guest_id="E3", name="Elder 3", elderly=True),
        Guest(guest_id="Y1", name="Youth 1", elderly=False),
    ]
    res = optimize_seating_plan(SeatingOptimizeRequest(venue=venue, guests=guests))
    assert res.solver_status == "OPTIMAL"
    assert res.validation_status == ValidationStatus.VALID_WITH_SOFT_VIOLATIONS
    assert res.validation_report is not None
    assert res.validation_report.is_hard_valid is True
    assert res.plan is not None

    by_guest = {a.guest_id: a.table_id for a in res.plan.assignments}
    assert by_guest["Y1"] == "T_DRAUGHT"
    assert sum(1 for gid in ("E1", "E2", "E3") if by_guest[gid] == "T_WARM") == 2
    assert any(v.code == "ELDERLY_IN_DRAUGHT_ZONE" for v in res.preference_violations)


def test_infeasible_wheelchair_and_pin_conflicts_detected(small_venue: Venue):
    # 3 wheelchair users when venue only has 2 wheelchair slots
    guests_wc = [
        Guest(guest_id=f"W{i}", name=f"WC {i}", wheelchair_required=True) for i in range(1, 4)
    ]
    res_wc = optimize_seating_plan(SeatingOptimizeRequest(venue=small_venue, guests=guests_wc))
    assert res_wc.solver_status == "INFEASIBLE"
    assert res_wc.validation_status == ValidationStatus.INFEASIBLE
    assert res_wc.plan is None
    assert any("Wheelchair guests" in d for d in res_wc.diagnostics)

    # Incompatible pair both pinned to T_WARM
    guests_pin = [
        Guest(
            guest_id="A",
            name="Uncle A",
            incompatible_guest_ids=["B"],
            preferences=SeatingPreference(pinned_table_id="T_WARM"),
        ),
        Guest(
            guest_id="B",
            name="Uncle B",
            preferences=SeatingPreference(pinned_table_id="T_WARM"),
        ),
    ]
    res_pin = optimize_seating_plan(SeatingOptimizeRequest(venue=small_venue, guests=guests_pin))
    assert res_pin.solver_status == "INFEASIBLE"
    assert res_pin.validation_status == ValidationStatus.INFEASIBLE
    assert any("Incompatible guests" in d for d in res_pin.diagnostics)


def test_solver_timeout_unknown_handled_cleanly(small_venue: Venue):
    guests = [Guest(guest_id="G1", name="Test")]
    mock_out = SolverOutput(
        solver_status="UNKNOWN",
        assignment_map=None,
        objective_value=None,
        solve_duration_ms=50.0,
        diagnostics=["Solver exited with status 'UNKNOWN' before finding a valid assignment within 0.05s."],
    )
    with patch("app.services.seating_service.solve_seating", return_value=mock_out):
        res = optimize_seating_plan(
            SeatingOptimizeRequest(venue=small_venue, guests=guests, time_limit_seconds=0.05)
        )
    assert res.solver_status == "UNKNOWN"
    assert res.validation_status == ValidationStatus.SOLVER_TIMEOUT_OR_UNKNOWN
    assert res.plan is None

"""Phase 2 tests for RSVP updates, plan versioning, movement analysis, and minimal-perturbation reoptimization."""

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.models.api_schemas import CreatePlanRequest, ReoptimizePlanRequest
from app.models.domain import (
    Guest,
    GuestPreferenceUpdate,
    RsvpChangeRequest,
    SeatingPreference,
    Table,
    ValidationStatus,
    Venue,
    ZoneType,
)
from app.optimizer.cpsat_solver import SolverOutput
from app.services.movement import build_movement_report
from app.services.seating_service import (
    create_stored_plan,
    get_stored_plan,
    reoptimize_stored_plan,
)
from app.services.validator import validate_reoptimization_invariants
from app.storage.base import InMemoryPlanStore, get_plan_store


@pytest.fixture(autouse=True)
def reset_default_plan_store():
    get_plan_store().clear()
    yield
    get_plan_store().clear()


def _make_rsvp_venue() -> Venue:
    return Venue(
        venue_id="rsvp-hall",
        name="Winter Banquet",
        default_max_wheelchairs_per_accessible_table=2,
        tables=[
            Table(
                table_id="T1",
                label="Warm Accessible 1",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                wheelchair_accessible=True,
                max_wheelchairs=2,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T2",
                label="Neutral Accessible 2",
                capacity=4,
                zone=ZoneType.SHELTERED_NEUTRAL,
                wheelchair_accessible=True,
                max_wheelchairs=2,
            ),
            Table(
                table_id="T3",
                label="Draught 3",
                capacity=4,
                zone=ZoneType.COLD_DRAUGHT,
                wheelchair_accessible=False,
                draught_exposed=True,
            ),
        ],
    )


def test_create_get_stage_rsvp_and_reoptimize_workflow(client: TestClient, sample_payload):
    # 1. Create plan v1 via API
    create_resp = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "sangeet-plan-1",
            "venue": sample_payload["venue"],
            "guests": sample_payload["guests"],
        },
    )
    assert create_resp.status_code == 201
    v1 = create_resp.json()
    assert v1["plan_id"] == "sangeet-plan-1"
    assert v1["version"] == 1
    assert len(v1["assignments"]) == 48

    # 2. Retrieve v1 via GET
    get_resp = client.get("/api/v1/seating/plans/sangeet-plan-1")
    assert get_resp.status_code == 200
    assert get_resp.json()["version"] == 1

    # 3. Stage RSVP delta (+2 new, -2 cancelled, 1 preference update)
    stage_resp = client.post(
        "/api/v1/seating/plans/sangeet-plan-1/rsvp",
        json={
            "add_guests": [
                {"guest_id": "G49", "name": "New Mama", "elderly": True, "preferences": {"prefer_warm_seating": True}},
                {"guest_id": "G50", "name": "New Mami", "elderly": True},
            ],
            "cancel_guest_ids": ["G47", "G48"],
            "update_guests": [
                {"guest_id": "G46", "vip": True, "preferences": {"preferred_zones": ["vip_stage"]}}
            ],
        },
    )
    assert stage_resp.status_code == 200
    staged = stage_resp.json()
    assert staged["current_version"] == 1
    assert staged["projected_active_guests"] == 48
    assert staged["added_count"] == 2
    assert staged["cancelled_count"] == 2
    assert staged["updated_count"] == 1

    # Ensure active plan v1 was NOT mutated before reoptimize
    still_v1 = client.get("/api/v1/seating/plans/sangeet-plan-1").json()
    assert still_v1["version"] == 1
    assert any(g["guest_id"] == "G47" for g in still_v1["active_guests"])

    # 4. Reoptimize consuming staged RSVP changes
    reopt_resp = client.post(
        "/api/v1/seating/plans/sangeet-plan-1/reoptimize",
        json={"minimize_movement": True},
    )
    assert reopt_resp.status_code == 200
    body = reopt_resp.json()
    assert body["previous_version"] == 1
    assert body["new_version"] == 2
    assert body["validation_report"]["is_hard_valid"] is True

    mr = body["movement_report"]
    assert mr["active_guests_before"] == 48
    assert mr["active_guests_after"] == 48
    assert mr["added_count"] == 2
    assert mr["cancelled_count"] == 2
    assert mr["updated_count"] == 1

    new_ids = {a["guest_id"] for a in body["plan"]["assignments"]}
    assert "G47" not in new_ids
    assert "G48" not in new_ids
    assert "G49" in new_ids
    assert "G50" in new_ids


def test_minimal_movement_accommodates_local_addition_with_zero_churn():
    venue = _make_rsvp_venue()
    store = InMemoryPlanStore()
    initial_guests = [
        Guest(guest_id="G1", name="Elder 1", elderly=True),
        Guest(guest_id="G2", name="Elder 2", elderly=True),
        Guest(guest_id="G3", name="Guest 3"),
        Guest(guest_id="G4", name="Guest 4"),
        Guest(guest_id="G5", name="Guest 5"),
        Guest(guest_id="G6", name="Guest 6"),
    ]
    v1 = create_stored_plan(CreatePlanRequest(plan_id="local-fit", venue=venue, guests=initial_guests), store=store)
    prev_map = {a.guest_id: a.table_id for a in v1.assignments}

    # Add 2 guests and cancel 1 -> plenty of open seats across the 12-seat venue
    res = reoptimize_stored_plan(
        "local-fit",
        ReoptimizePlanRequest(
            rsvp_changes=RsvpChangeRequest(
                add_guests=[
                    Guest(guest_id="G7", name="New 7"),
                    Guest(guest_id="G8", name="New 8"),
                ],
                cancel_guest_ids=["G6"],
            ),
            minimize_movement=True,
        ),
        store=store,
    )
    assert res.validation_report is not None and res.validation_report.is_hard_valid is True
    assert res.movement_report is not None
    assert res.movement_report.existing_guests_moved == 0
    assert res.new_version == 2
    new_map = {a.guest_id: a.table_id for a in res.plan.assignments}
    assert "G6" not in new_map
    assert "G7" in new_map and "G8" in new_map
    for gid in ("G1", "G2", "G3", "G4", "G5"):
        assert new_map[gid] == prev_map[gid]


def test_necessary_movement_forced_by_wheelchair_update_and_incompatibility():
    venue = _make_rsvp_venue()
    store = InMemoryPlanStore()
    # Fill T1 & T2 with pinned guests except leave room at T2, and seat G9 at inaccessible T3
    guests = [
        Guest(guest_id="G1", name="P1", preferences=SeatingPreference(pinned_table_id="T1")),
        Guest(guest_id="G2", name="P2", preferences=SeatingPreference(pinned_table_id="T1")),
        Guest(guest_id="G3", name="P3", preferences=SeatingPreference(pinned_table_id="T1")),
        Guest(guest_id="G4", name="P4", preferences=SeatingPreference(pinned_table_id="T1")),
        Guest(guest_id="G5", name="P5", preferences=SeatingPreference(pinned_table_id="T2")),
        Guest(guest_id="G6", name="P6", preferences=SeatingPreference(pinned_table_id="T2")),
        Guest(guest_id="G9", name="Guest 9", preferences=SeatingPreference(pinned_table_id=None)),
    ]
    # Add 2 more pinned to T2? No, keep T2 at 2/4 so G9 starts at T2 or T3; force G9 to T3 first via pin, then remove pin & enable wheelchair!
    guests[-1] = Guest(
        guest_id="G9",
        name="Guest 9",
        preferences=SeatingPreference(pinned_table_id="T3"),
    )
    v1 = create_stored_plan(CreatePlanRequest(plan_id="force-move", venue=venue, guests=guests), store=store)
    assert next(a.table_id for a in v1.assignments if a.guest_id == "G9") == "T3"

    # Update G9: clear pin and require wheelchair -> MUST move off T3 to accessible T2!
    # Also add NEW_10 incompatible with G5 (who is pinned at T2) -> NEW_10 cannot sit at T2, must go to T3
    res = reoptimize_stored_plan(
        "force-move",
        ReoptimizePlanRequest(
            rsvp_changes=RsvpChangeRequest(
                update_guests=[
                    GuestPreferenceUpdate(
                        guest_id="G9",
                        wheelchair_required=True,
                        preferences=SeatingPreference(pinned_table_id=None),
                    )
                ],
                add_guests=[
                    Guest(guest_id="NEW_10", name="New Rival", incompatible_guest_ids=["G5"])
                ],
            ),
            minimize_movement=True,
        ),
        store=store,
    )
    assert res.validation_report is not None and res.validation_report.is_hard_valid is True
    assert res.plan is not None
    new_map = {a.guest_id: a.table_id for a in res.plan.assignments}
    assert new_map["G9"] == "T2"
    assert new_map["NEW_10"] == "T3"
    assert res.movement_report is not None
    assert res.movement_report.existing_guests_moved == 1
    g9_mov = next(m for m in res.movement_report.guest_movements if m.guest_id == "G9")
    assert g9_mov.moved is True
    assert g9_mov.reason == "wheelchair_accessibility_requirement"


def test_noop_rsvp_change_preserves_all_assignments_and_increments_version():
    venue = _make_rsvp_venue()
    store = InMemoryPlanStore()
    guests = [Guest(guest_id=f"G{i}", name=f"Guest {i}") for i in range(1, 7)]
    v1 = create_stored_plan(CreatePlanRequest(plan_id="noop-plan", venue=venue, guests=guests), store=store)

    res = reoptimize_stored_plan(
        "noop-plan",
        ReoptimizePlanRequest(rsvp_changes=RsvpChangeRequest(), minimize_movement=True),
        store=store,
    )
    assert res.previous_version == 1
    assert res.new_version == 2
    assert res.movement_report is not None
    assert res.movement_report.existing_guests_moved == 0
    assert res.movement_report.tables_affected_count == 0
    assert get_stored_plan("noop-plan", store=store).version == 2


def test_invalid_rsvp_requests_rejected_without_mutating_plan(client: TestClient, sample_payload):
    client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "strict-plan",
            "venue": sample_payload["venue"],
            "guests": sample_payload["guests"],
        },
    )

    # Cancel nonexistent guest
    r1 = client.post(
        "/api/v1/seating/plans/strict-plan/rsvp",
        json={"cancel_guest_ids": ["NO_SUCH_ID"]},
    )
    assert r1.status_code == 422

    # Duplicate cancel IDs
    r2 = client.post(
        "/api/v1/seating/plans/strict-plan/rsvp",
        json={"cancel_guest_ids": ["G01", "G01"]},
    )
    assert r2.status_code == 422

    # Add already-existing guest ID
    r3 = client.post(
        "/api/v1/seating/plans/strict-plan/rsvp",
        json={"add_guests": [{"guest_id": "G01", "name": "Dup"}]},
    )
    assert r3.status_code == 422

    # Invalid pinned table reference in update
    r4 = client.post(
        "/api/v1/seating/plans/strict-plan/rsvp",
        json={
            "update_guests": [
                {"guest_id": "G02", "preferences": {"pinned_table_id": "BAD_TABLE"}}
            ]
        },
    )
    assert r4.status_code == 422

    # Unknown plan 404
    r5 = client.get("/api/v1/seating/plans/missing-plan")
    assert r5.status_code == 404


def test_failed_infeasible_and_timeout_reoptimization_preserves_previous_plan(client: TestClient):
    venue = _make_rsvp_venue()  # capacity 12
    guests = [Guest(guest_id=f"G{i}", name=f"Guest {i}") for i in range(1, 11)]  # 10 guests
    create_resp = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "preserve-plan",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    )
    assert create_resp.status_code == 201
    v1_snapshot = create_resp.json()

    # Case A: Infeasible RSVP (+5 guests -> 15 > 12 capacity)
    infeas_resp = client.post(
        "/api/v1/seating/plans/preserve-plan/reoptimize",
        json={
            "rsvp_changes": {
                "add_guests": [{"guest_id": f"X{i}", "name": f"Extra {i}"} for i in range(1, 6)]
            }
        },
    )
    assert infeas_resp.status_code == 200
    infeas_body = infeas_resp.json()
    assert infeas_body["validation_status"] == "INFEASIBLE"
    assert infeas_body["previous_plan_preserved"] is True
    assert infeas_body["new_version"] == 1
    assert infeas_body["plan"] is None

    # Verify stored plan is completely untouched
    after_infeas = client.get("/api/v1/seating/plans/preserve-plan").json()
    assert after_infeas["version"] == 1
    assert after_infeas["assignments"] == v1_snapshot["assignments"]

    # Case B: Solver timeout / UNKNOWN status preserves previous valid plan
    timeout_out = SolverOutput(
        solver_status="UNKNOWN",
        assignment_map=None,
        objective_value=None,
        solve_duration_ms=25.0,
        diagnostics=["Timed out in Stage 1."],
    )
    with patch("app.services.seating_service.reoptimize_seating", return_value=timeout_out):
        t_resp = client.post(
            "/api/v1/seating/plans/preserve-plan/reoptimize",
            json={"rsvp_changes": {"add_guests": [{"guest_id": "X99", "name": "Late"}]}},
        )
    assert t_resp.status_code == 200
    t_body = t_resp.json()
    assert t_body["solver_status"] == "UNKNOWN"
    assert t_body["validation_status"] == "SOLVER_TIMEOUT_OR_UNKNOWN"
    assert t_body["previous_plan_preserved"] is True
    assert t_body["new_version"] == 1

    after_timeout = client.get("/api/v1/seating/plans/preserve-plan").json()
    assert after_timeout["version"] == 1
    assert after_timeout["assignments"] == v1_snapshot["assignments"]


def test_reoptimization_validator_catches_cancelled_guest_or_movement_mismatch():
    venue = _make_rsvp_venue()
    prev_guests = [Guest(guest_id="G1", name="One"), Guest(guest_id="G2", name="Two")]
    new_guests = [Guest(guest_id="G1", name="One"), Guest(guest_id="G3", name="Three")]
    prev_map = {"G1": "T1", "G2": "T1"}
    # Deliberately buggy new_map keeps cancelled G2 and omits new G3
    bad_new_map = {"G1": "T2", "G2": "T1"}

    report = build_movement_report(
        venue=venue,
        previous_guests=prev_guests,
        new_guests=new_guests,
        previous_assignments=prev_map,
        new_assignments=bad_new_map,
        added_ids={"G3"},
        cancelled_ids={"G2"},
        updated_ids=set(),
        incompat_pairs=[],
    )
    val = validate_reoptimization_invariants(
        venue=venue,
        previous_guests=prev_guests,
        new_guests=new_guests,
        previous_assignments=prev_map,
        new_assignments=bad_new_map,
        added_ids={"G3"},
        cancelled_ids={"G2"},
        movement_report=report,
    )
    assert val.is_hard_valid is False
    codes = {v.code for v in val.hard_violations}
    assert "CANCELLED_GUEST_STILL_ASSIGNED" in codes
    assert "NEW_GUEST_UNASSIGNED" in codes


def test_partial_guest_update_get_roundtrip_preserves_unset_fields_and_explicit_nulls(client: TestClient):
    venue = _make_rsvp_venue()
    guests = [
        {
            "guest_id": "G1",
            "name": "Dadi Kamla",
            "elderly": True,
            "wheelchair_required": False,
            "family_group_id": "FAM_1",
            "companion_group_id": "COMP_1",
            "comfort_requirement": "STANDARD",
            "vip": True,
        },
        {
            "guest_id": "G2",
            "name": "Rohan Sharma",
            "family_group_id": "FAM_2",
            "companion_group_id": "COMP_1",
            "comfort_requirement": "STANDARD",
        },
        {
            "guest_id": "G3",
            "name": "Meera Iyer",
            "family_group_id": "FAM_3",
            "comfort_requirement": "STANDARD",
        },
        {
            "guest_id": "G4",
            "name": "Asha Verma",
            "companion_group_id": "COMP_1",
            "comfort_requirement": "STANDARD",
        },
    ]

    create_resp = client.post(
        "/api/v1/seating/plans",
        json={"plan_id": "partial-roundtrip-plan", "venue": venue.model_dump(mode="json"), "guests": guests},
    )
    assert create_resp.status_code == 201
    assert create_resp.json()["revision"] == 1

    # Stage partial updates: G1 sets comfort + clears family_group_id=None; G2 clears companion_group_id=None
    stage_1 = client.post(
        "/api/v1/seating/plans/partial-roundtrip-plan/rsvp?expected_revision=1",
        json={
            "add_guests": [],
            "cancel_guest_ids": [],
            "update_guests": [
                {"guest_id": "G1", "comfort_requirement": "REQUIRES_WARM", "family_group_id": None},
                {"guest_id": "G2", "companion_group_id": None},
            ],
        },
    )
    assert stage_1.status_code == 200
    assert stage_1.json()["current_revision"] == 2

    # Retrieve full StoredSeatingPlan via GET and verify serialization contract
    get_resp = client.get("/api/v1/seating/plans/partial-roundtrip-plan")
    assert get_resp.status_code == 200
    plan_json = get_resp.json()
    for required_key in ("plan_id", "version", "revision", "venue", "active_guests", "assignments", "table_summaries", "validation_report"):
        assert required_key in plan_json

    by_upd_id = {u["guest_id"]: u for u in plan_json["pending_rsvp_changes"]["update_guests"]}
    assert set(by_upd_id["G1"].keys()) == {"guest_id", "comfort_requirement", "family_group_id"}
    assert by_upd_id["G1"]["comfort_requirement"] == "REQUIRES_WARM"
    assert by_upd_id["G1"]["family_group_id"] is None
    assert "elderly" not in by_upd_id["G1"]
    assert "vip" not in by_upd_id["G1"]

    assert set(by_upd_id["G2"].keys()) == {"guest_id", "companion_group_id"}
    assert by_upd_id["G2"]["companion_group_id"] is None
    assert "family_group_id" not in by_upd_id["G2"]

    # Round-trip retrieved partial updates alongside an unrelated update on G3
    stage_2 = client.post(
        "/api/v1/seating/plans/partial-roundtrip-plan/rsvp?expected_revision=2",
        json={
            "add_guests": [],
            "cancel_guest_ids": [],
            "update_guests": [
                by_upd_id["G1"],
                by_upd_id["G2"],
                {"guest_id": "G3", "vip": True, "comfort_requirement": "COLD_SENSITIVE"},
            ],
        },
    )
    assert stage_2.status_code == 200
    assert stage_2.json()["current_revision"] == 3
    assert stage_2.json()["updated_count"] == 3

    reopt = client.post(
        "/api/v1/seating/plans/partial-roundtrip-plan/reoptimize",
        json={"expected_revision": 3, "minimize_movement": True},
    )
    assert reopt.status_code == 200
    reopt_plan = reopt.json()["plan"]
    assert reopt_plan["version"] == 2
    assert reopt_plan["revision"] == 4
    active_by_id = {g["guest_id"]: g for g in reopt_plan["active_guests"]}

    assert active_by_id["G1"]["comfort_requirement"] == "REQUIRES_WARM"
    assert active_by_id["G1"]["family_group_id"] is None
    assert active_by_id["G1"]["elderly"] is True
    assert active_by_id["G1"]["vip"] is True
    assert active_by_id["G1"]["companion_group_id"] == "COMP_1"

    assert active_by_id["G2"]["companion_group_id"] is None
    assert active_by_id["G2"]["family_group_id"] == "FAM_2"

    assert active_by_id["G3"]["vip"] is True
    assert active_by_id["G3"]["comfort_requirement"] == "COLD_SENSITIVE"
    assert active_by_id["G3"]["family_group_id"] == "FAM_3"

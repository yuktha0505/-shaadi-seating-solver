"""Cold Wave Phase 3 tests: incident proposal lifecycle, revision concurrency, DynamoDB mocks, and API contracts."""

from __future__ import annotations

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional
from unittest.mock import patch

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from app.models.api_schemas import (
    ColdWaveDecisionRequest,
    ColdWaveProposeRequest,
    CreatePlanRequest,
    ReoptimizePlanRequest,
)
from app.models.domain import (
    ColdWaveOptimizationResult,
    ComfortRequirement,
    Guest,
    RsvpChangeRequest,
    SeatingAssignment,
    SeatingPlan,
    StoredSeatingPlan,
    Table,
    ValidationStatus,
    Venue,
    VenueZone,
    ZoneOperationalState,
    ZoneType,
)
from app.services.seating_service import (
    ProposalNotFoundError,
    approve_cold_wave_proposal,
    create_stored_plan,
    get_pending_cold_wave_proposal,
    get_stored_plan,
    propose_cold_wave_incident,
    reject_cold_wave_proposal,
    reoptimize_stored_plan,
    stage_rsvp_changes,
)
from app.services.validator import validate_cold_wave_plan
from app.storage.base import InMemoryPlanStore, OptimisticConcurrencyError, get_plan_store
from app.storage.dynamodb_store import DynamoDBPlanStore
from app.storage.s3_service import S3StorageService
from tests.test_aws_s3_and_api import FakeS3Client


@pytest.fixture(autouse=True)
def clean_store():
    get_plan_store().clear()
    yield
    get_plan_store().clear()


def _make_dual_wing_venue() -> Venue:
    return Venue(
        venue_id="cw-lifecycle-hall",
        name="Lifecycle Courtyard",
        default_max_wheelchairs_per_accessible_table=1,
        zones=[
            VenueZone(
                zone_id="Z_EAST",
                name="East Heated Wing",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.NORMAL,
            ),
            VenueZone(
                zone_id="Z_WEST",
                name="West Heated Wing",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.NORMAL,
            ),
            VenueZone(
                zone_id="Z_NEUT",
                name="Central Pavilion",
                thermal_classification=ZoneType.SHELTERED_NEUTRAL,
                operational_state=ZoneOperationalState.NORMAL,
            ),
        ],
        tables=[
            Table(
                table_id="T_EAST",
                capacity=2,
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
                zone_id="Z_NEUT",
                wheelchair_accessible=False,
            ),
        ],
    )


def _make_guests() -> List[Guest]:
    return [
        Guest(
            guest_id="G_ELDER_W",
            name="Dadi East",
            elderly=True,
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            preferences={"preferred_zones": [ZoneType.WARM_HEATED], "pinned_table_id": None},
        ),
        Guest(guest_id="G_STD_E", name="Amit East", comfort_requirement=ComfortRequirement.STANDARD),
        Guest(guest_id="G_STD_N1", name="Riya Neutral", comfort_requirement=ComfortRequirement.STANDARD),
        Guest(guest_id="G_STD_N2", name="Kabir Neutral", comfort_requirement=ComfortRequirement.STANDARD),
    ]


class StrictMockDynamoDBClient:
    """Mock boto3 DynamoDB client enforcing revision, version, and pending_proposal_id conditions."""

    def __init__(self) -> None:
        self.items: Dict[str, Dict[str, Any]] = {}
        self.put_calls: int = 0
        self.last_condition: Optional[str] = None

    def put_item(self, **kwargs: Any) -> Dict[str, Any]:
        self.put_calls += 1
        item = kwargs["Item"]
        pid = item["plan_id"]["S"]
        cond = kwargs.get("ConditionExpression", "")
        values = kwargs.get("ExpressionAttributeValues", {})
        self.last_condition = cond
        existing = self.items.get(pid)

        def _fail(msg: str) -> None:
            raise ClientError(
                {"Error": {"Code": "ConditionalCheckFailedException", "Message": msg}},
                "PutItem",
            )

        if cond == "attribute_not_exists(plan_id)":
            if existing is not None:
                _fail("Item already exists")
        elif cond:
            if existing is None:
                _fail("Item missing")
            if "#ver = :expected_version" in cond:
                if existing["version"]["N"] != values[":expected_version"]["N"]:
                    _fail("Version mismatch")
            if "#rev = :expected_revision" in cond:
                actual_rev = existing.get("revision", {"N": "1"})["N"]
                if actual_rev != values[":expected_revision"]["N"]:
                    _fail("Revision mismatch")
            if "attribute_not_exists(#ppid)" in cond:
                if "pending_proposal_id" in existing:
                    _fail("Pending proposal already exists")
            if "#ppid = :expected_proposal_id" in cond:
                actual_ppid = existing.get("pending_proposal_id", {}).get("S")
                if actual_ppid != values[":expected_proposal_id"]["S"]:
                    _fail("Pending proposal ID mismatch")

        self.items[pid] = json.loads(json.dumps(item))
        return {"ResponseMetadata": {"HTTPStatusCode": 200}}

    def get_item(self, **kwargs: Any) -> Dict[str, Any]:
        pid = kwargs["Key"]["plan_id"]["S"]
        found = self.items.get(pid)
        return {"Item": json.loads(json.dumps(found))} if found is not None else {}


# --- Integration test with real Cold Wave CP-SAT optimizer + approval + validator ---


def test_real_optimizer_proposal_retrieval_approval_and_subsequent_rsvp(client: TestClient):
    venue = _make_dual_wing_venue()
    guests = [
        Guest(
            guest_id="NANI",
            name="Nani",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            preferences={"preferred_zones": [ZoneType.WARM_HEATED]},
        ),
        Guest(guest_id="CARER", name="Carer", companion_group_id=None),
        Guest(guest_id="S1", name="Std One"),
    ]

    create_resp = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "cw-real-1",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    assert created["version"] == 1
    assert created["revision"] == 1
    assert created["pending_cold_wave_proposal"] is None

    # No proposal initially -> 404
    assert client.get("/api/v1/seating/plans/cw-real-1/cold-wave/proposal").status_code == 404

    # Find whichever warm wing currently holds NANI and fail THAT wing!
    before_assignments = {a["guest_id"]: a["table_id"] for a in created["assignments"]}
    nani_table = before_assignments["NANI"]
    failed_zone = "Z_EAST" if nani_table == "T_EAST" else "Z_WEST"
    healthy_table = "T_WEST" if nani_table == "T_EAST" else "T_EAST"

    prop_resp = client.post(
        "/api/v1/seating/plans/cw-real-1/cold-wave/propose",
        json={
            "zone_id": failed_zone,
            "operational_state": "HEATER_FAILURE",
            "expected_revision": 1,
        },
    )
    assert prop_resp.status_code == 200
    prop_body = prop_resp.json()
    assert prop_body["proposal_created"] is True
    assert prop_body["current_version"] == 1
    assert prop_body["current_revision"] == 2
    assert prop_body["solver_status"] == "OPTIMAL"
    assert prop_body["is_optimal_proven"] is True
    proposal = prop_body["proposal"]
    assert proposal["base_version"] == 1
    assert proposal["base_revision"] == 1
    assert proposal["unprotected_count"] == 0
    proposed_map = {a["guest_id"]: a["table_id"] for a in proposal["proposed_assignments"]}
    assert proposed_map["NANI"] == healthy_table

    # Active plan MUST remain byte-for-byte / logically untouched after proposal creation
    active_after_propose = client.get("/api/v1/seating/plans/cw-real-1").json()
    assert active_after_propose["version"] == 1
    assert active_after_propose["revision"] == 2
    assert {a["guest_id"]: a["table_id"] for a in active_after_propose["assignments"]} == before_assignments
    assert next(z for z in active_after_propose["venue"]["zones"] if z["zone_id"] == failed_zone)[
        "operational_state"
    ] == "NORMAL"

    # GET pending proposal returns the exact proposal
    get_prop_resp = client.get("/api/v1/seating/plans/cw-real-1/cold-wave/proposal")
    assert get_prop_resp.status_code == 200
    assert get_prop_resp.json()["proposal_id"] == proposal["proposal_id"]

    # Approve proposal -> applies seating, clears proposal, increments version=2 & revision=3
    approve_resp = client.post(
        "/api/v1/seating/plans/cw-real-1/cold-wave/approve",
        json={
            "proposal_id": proposal["proposal_id"],
            "expected_version": 1,
            "expected_revision": 2,
        },
    )
    assert approve_resp.status_code == 200
    approved = approve_resp.json()
    assert approved["version"] == 2
    assert approved["revision"] == 3
    assert approved["pending_cold_wave_proposal"] is None
    assert {a["guest_id"]: a["table_id"] for a in approved["assignments"]} == proposed_map
    assert next(z for z in approved["venue"]["zones"] if z["zone_id"] == failed_zone)[
        "operational_state"
    ] == "HEATER_FAILURE"

    # Independently validate persisted active plan with Cold Wave validator
    approved_model = StoredSeatingPlan.model_validate(approved)
    val_rep = validate_cold_wave_plan(
        venue=approved_model.venue,
        guests=approved_model.active_guests,
        guest_table_map={a.guest_id: a.table_id for a in approved_model.assignments},
    )
    assert val_rep.is_hard_valid is True

    # GET proposal now returns 404; RSVP staging works again
    assert client.get("/api/v1/seating/plans/cw-real-1/cold-wave/proposal").status_code == 404
    rsvp_resp = client.post(
        "/api/v1/seating/plans/cw-real-1/rsvp",
        json={"add_guests": [{"guest_id": "NEW1", "name": "New Arrival"}]},
    )
    assert rsvp_resp.status_code == 200
    assert rsvp_resp.json()["current_revision"] == 4


# --- Proposal generation tests ---


def test_proposal_generation_infeasible_and_feasible_status_and_conflicts(client: TestClient):
    venue = _make_dual_wing_venue()
    # 7 guests: Z_EAST (2) + Z_WEST (4) = 6 remaining if Z_NEUT becomes UNAVAILABLE -> INFEASIBLE!
    guests = [Guest(guest_id=f"G{i}", name=f"Guest {i}") for i in range(1, 8)]
    client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "prop-gen-cases",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    )

    # 1. Missing plan / invalid zone -> 404 / 422
    assert (
        client.post(
            "/api/v1/seating/plans/missing-id/cold-wave/propose",
            json={"zone_id": "Z_EAST", "operational_state": "HEATER_FAILURE"},
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/seating/plans/prop-gen-cases/cold-wave/propose",
            json={"zone_id": "Z_NOPE", "operational_state": "HEATER_FAILURE"},
        ).status_code
        == 422
    )

    # 2. Infeasible incident does NOT persist proposal and does NOT bump revision
    inf_resp = client.post(
        "/api/v1/seating/plans/prop-gen-cases/cold-wave/propose",
        json={"zone_id": "Z_NEUT", "operational_state": "UNAVAILABLE"},
    )
    assert inf_resp.status_code == 200
    inf_body = inf_resp.json()
    assert inf_body["proposal_created"] is False
    assert inf_body["solver_status"] == "INFEASIBLE"
    assert inf_body["proposal"] is None
    assert inf_body["current_version"] == 1
    assert inf_body["current_revision"] == 1
    assert client.get("/api/v1/seating/plans/prop-gen-cases/cold-wave/proposal").status_code == 404

    # 3. Missing witness (solver UNKNOWN/timeout) does NOT persist
    plan_obj = get_stored_plan("prop-gen-cases")
    unknown_res = ColdWaveOptimizationResult(
        venue_id=venue.venue_id,
        solver_status="UNKNOWN",
        validation_status=ValidationStatus.SOLVER_TIMEOUT_OR_UNKNOWN,
        is_optimal_proven=False,
        stage_statuses={"stage1": "UNKNOWN"},
        solve_duration_ms=50.0,
        plan=None,
        diagnostics=["Stage 1 timeout"],
    )
    with patch("app.services.seating_service.run_cold_wave_incident_optimization", return_value=unknown_res):
        unk_resp = client.post(
            "/api/v1/seating/plans/prop-gen-cases/cold-wave/propose",
            json={"zone_id": "Z_EAST", "operational_state": "HEATER_FAILURE"},
        )
    assert unk_resp.status_code == 200
    assert unk_resp.json()["proposal_created"] is False
    assert unk_resp.json()["solver_status"] == "UNKNOWN"
    assert get_stored_plan("prop-gen-cases").revision == 1

    # 4. FEASIBLE witness preserves solver_status="FEASIBLE" and is_optimal_proven=False
    feasible_res = ColdWaveOptimizationResult(
        venue_id=venue.venue_id,
        solver_status="FEASIBLE",
        validation_status=ValidationStatus.VALID,
        is_optimal_proven=False,
        stage_statuses={"stage1": "OPTIMAL", "stage2": "FEASIBLE"},
        unprotected_count=0,
        requires_warm_unprotected_count=0,
        cold_sensitive_unprotected_count=0,
        pin_override_count=0,
        weighted_movement_cost=0.0,
        comfort_objective_value=None,
        solve_duration_ms=120.0,
        plan=SeatingPlan(
            venue_id=venue.venue_id,
            assignments=plan_obj.assignments,
            table_summaries=plan_obj.table_summaries,
        ),
        validation_report=plan_obj.validation_report,
        diagnostics=["Stage 2 FEASIBLE: optimality unproven."],
    )
    with patch("app.services.seating_service.run_cold_wave_incident_optimization", return_value=feasible_res):
        feas_resp = client.post(
            "/api/v1/seating/plans/prop-gen-cases/cold-wave/propose",
            json={"zone_id": "Z_EAST", "operational_state": "HEATER_FAILURE"},
        )
    assert feas_resp.status_code == 200
    feas_body = feas_resp.json()
    assert feas_body["proposal_created"] is True
    assert feas_body["solver_status"] == "FEASIBLE"
    assert feas_body["is_optimal_proven"] is False
    assert feas_body["current_revision"] == 2
    assert feas_body["proposal"]["solver_status"] == "FEASIBLE"
    assert feas_body["proposal"]["is_optimal_proven"] is False

    # 5. Existing pending proposal blocks creating another (409)
    dup_resp = client.post(
        "/api/v1/seating/plans/prop-gen-cases/cold-wave/propose",
        json={"zone_id": "Z_WEST", "operational_state": "REDUCED_HEATING"},
    )
    assert dup_resp.status_code == 409


def test_stale_revision_prevents_proposal_persistence(client: TestClient):
    store = get_plan_store()
    venue = _make_dual_wing_venue()
    guests = [Guest(guest_id="G1", name="G1"), Guest(guest_id="G2", name="G2")]
    create_stored_plan(CreatePlanRequest(plan_id="stale-prop", venue=venue, guests=guests), store=store)

    # Stage RSVP bumps revision to 2
    stage_rsvp_changes(
        "stale-prop",
        RsvpChangeRequest(add_guests=[Guest(guest_id="G3", name="G3")]),
        store=store,
    )
    assert get_stored_plan("stale-prop", store=store).revision == 2

    # Caller with stale expected_revision=1 gets 409 without persistence
    resp = client.post(
        "/api/v1/seating/plans/stale-prop/cold-wave/propose",
        json={"zone_id": "Z_EAST", "operational_state": "HEATER_FAILURE", "expected_revision": 1},
    )
    assert resp.status_code == 409
    assert get_stored_plan("stale-prop", store=store).pending_cold_wave_proposal is None


# --- Approval & Rejection lifecycle tests ---


def test_approval_version_only_increments_when_assignments_change():
    store = InMemoryPlanStore()
    venue = _make_dual_wing_venue()
    # Two STANDARD guests seated nowhere near protected requirements; HEATER_FAILURE on Z_NEUT requires 0 moves
    guests = [Guest(guest_id="S1", name="S1"), Guest(guest_id="S2", name="S2")]
    plan = create_stored_plan(CreatePlanRequest(plan_id="zero-move", venue=venue, guests=guests), store=store)
    orig_map = {a.guest_id: a.table_id for a in plan.assignments}

    prop_res = propose_cold_wave_incident(
        "zero-move",
        ColdWaveProposeRequest(zone_id="Z_NEUT", operational_state=ZoneOperationalState.REDUCED_HEATING),
        store=store,
    )
    assert prop_res.proposal is not None
    # Force proposed_assignments identical to current assignments cleanly
    stored_mid = get_stored_plan("zero-move", store=store)
    assert stored_mid.revision == 2
    assert stored_mid.version == 1

    # Ensure proposed map equals orig_map (zero assignment delta)
    if {a.guest_id: a.table_id for a in prop_res.proposal.proposed_assignments} != orig_map:
        stored_mid.pending_cold_wave_proposal.proposed_assignments = list(stored_mid.assignments)  # type: ignore[union-attr]
        store.save_plan(stored_mid, expected_version=1, expected_revision=2)

    approved = approve_cold_wave_proposal(
        "zero-move",
        ColdWaveDecisionRequest(
            proposal_id=prop_res.proposal.proposal_id,
            expected_version=1,
            expected_revision=2,
        ),
        store=store,
    )
    # Zone state updated & pending proposal cleared & revision bumped, while version stays 1!
    assert approved.version == 1
    assert approved.revision == 3
    assert approved.pending_cold_wave_proposal is None
    assert approved.venue.get_zone("Z_NEUT").operational_state == ZoneOperationalState.REDUCED_HEATING


def test_approval_rejects_invalid_proposal_wrong_id_stale_state_and_repeats(client: TestClient):
    store = get_plan_store()
    venue = _make_dual_wing_venue()
    guests = [
        Guest(guest_id="G1", name="G1", comfort_requirement=ComfortRequirement.REQUIRES_WARM),
        Guest(guest_id="G2", name="G2", wheelchair_required=True),
    ]
    create_stored_plan(CreatePlanRequest(plan_id="appr-guards", venue=venue, guests=guests), store=store)

    prop = propose_cold_wave_incident(
        "appr-guards",
        ColdWaveProposeRequest(zone_id="Z_EAST", operational_state=ZoneOperationalState.UNAVAILABLE),
        store=store,
    ).proposal
    assert prop is not None

    # Wrong proposal_id -> 409
    r_wrong = client.post(
        "/api/v1/seating/plans/appr-guards/cold-wave/approve",
        json={"proposal_id": "cwp-wrong", "expected_version": 1, "expected_revision": 2},
    )
    assert r_wrong.status_code == 409

    # Wrong expected_version / expected_revision -> 409
    assert (
        client.post(
            "/api/v1/seating/plans/appr-guards/cold-wave/approve",
            json={"proposal_id": prop.proposal_id, "expected_version": 99, "expected_revision": 2},
        ).status_code
        == 409
    )
    assert (
        client.post(
            "/api/v1/seating/plans/appr-guards/cold-wave/approve",
            json={"proposal_id": prop.proposal_id, "expected_version": 1, "expected_revision": 1},
        ).status_code
        == 409
    )

    # Corrupt pending proposal assignment into UNAVAILABLE zone -> fails independent validation (422) & preserves active plan!
    saved = get_stored_plan("appr-guards", store=store)
    corrupted = saved.model_copy(deep=True)
    assert corrupted.pending_cold_wave_proposal is not None
    corrupted.pending_cold_wave_proposal.proposed_assignments[0] = SeatingAssignment(
        guest_id="G1",
        guest_name="G1",
        table_id="T_EAST",
        zone=ZoneType.WARM_HEATED,
    )
    store.save_plan(corrupted, expected_version=1, expected_revision=2)

    r_bad_val = client.post(
        "/api/v1/seating/plans/appr-guards/cold-wave/approve",
        json={"proposal_id": prop.proposal_id, "expected_version": 1, "expected_revision": 2},
    )
    assert r_bad_val.status_code == 422
    still_pending = get_stored_plan("appr-guards", store=store)
    assert still_pending.version == 1
    assert still_pending.revision == 2
    assert still_pending.pending_cold_wave_proposal is not None

    # Restore valid proposal, verify stale base_version/base_revision guard -> 409
    saved_stale = saved.model_copy(deep=True)
    assert saved_stale.pending_cold_wave_proposal is not None
    saved_stale.pending_cold_wave_proposal.base_revision = 99
    store.save_plan(saved_stale, expected_version=1, expected_revision=2)
    assert (
        client.post(
            "/api/v1/seating/plans/appr-guards/cold-wave/approve",
            json={"proposal_id": prop.proposal_id},
        ).status_code
        == 409
    )

    # Restore valid proposal -> approve cleanly, then repeated approval fails cleanly (404)
    store.save_plan(saved, expected_version=1, expected_revision=2)
    r_ok = client.post(
        "/api/v1/seating/plans/appr-guards/cold-wave/approve",
        json={"proposal_id": prop.proposal_id, "expected_version": 1, "expected_revision": 2},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["revision"] == 3
    assert r_ok.json()["pending_cold_wave_proposal"] is None

    r_repeat = client.post(
        "/api/v1/seating/plans/appr-guards/cold-wave/approve",
        json={"proposal_id": prop.proposal_id},
    )
    assert r_repeat.status_code == 404
    assert get_stored_plan("appr-guards", store=store).revision == 3


def test_rejection_lifecycle_and_conflicting_mutations_blocked(client: TestClient):
    venue = _make_dual_wing_venue()
    guests = _make_guests()
    create = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "reject-test",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    ).json()
    orig_assignments = create["assignments"]

    prop = client.post(
        "/api/v1/seating/plans/reject-test/cold-wave/propose",
        json={"zone_id": "Z_EAST", "operational_state": "HEATER_FAILURE"},
    ).json()["proposal"]
    assert prop is not None

    # Conflicting mutations while pending MUST return 409 Conflict:
    # 1) RSVP staging
    r_rsvp = client.post(
        "/api/v1/seating/plans/reject-test/rsvp",
        json={"add_guests": [{"guest_id": "NEW1", "name": "Blocked Guest"}]},
    )
    assert r_rsvp.status_code == 409

    # 2) Ordinary reoptimization
    r_reopt = client.post(
        "/api/v1/seating/plans/reject-test/reoptimize",
        json={"rsvp_changes": {"add_guests": [{"guest_id": "NEW1", "name": "Blocked Guest"}]}},
    )
    assert r_reopt.status_code == 409

    # Wrong proposal_id on reject -> 409 without mutating revision
    r_bad_rej = client.post(
        "/api/v1/seating/plans/reject-test/cold-wave/reject",
        json={"proposal_id": "cwp-wrong", "expected_version": 1, "expected_revision": 2},
    )
    assert r_bad_rej.status_code == 409
    assert client.get("/api/v1/seating/plans/reject-test").json()["revision"] == 2

    # Valid rejection -> clears pending proposal, keeps version=1 & original assignments, increments revision=3
    r_rej = client.post(
        "/api/v1/seating/plans/reject-test/cold-wave/reject",
        json={"proposal_id": prop["proposal_id"], "expected_version": 1, "expected_revision": 2},
    )
    assert r_rej.status_code == 200
    rej_body = r_rej.json()
    assert rej_body["version"] == 1
    assert rej_body["revision"] == 3
    assert rej_body["pending_cold_wave_proposal"] is None
    assert rej_body["assignments"] == orig_assignments

    # Repeated rejection fails with 404 and does NOT increment revision
    assert (
        client.post(
            "/api/v1/seating/plans/reject-test/cold-wave/reject",
            json={"proposal_id": prop["proposal_id"]},
        ).status_code
        == 404
    )
    assert client.get("/api/v1/seating/plans/reject-test").json()["revision"] == 3


def test_concurrent_inmemory_approval_and_propose_race():
    store = InMemoryPlanStore()
    venue = _make_dual_wing_venue()
    guests = _make_guests()
    create_stored_plan(CreatePlanRequest(plan_id="race-mem", venue=venue, guests=guests), store=store)

    prop = propose_cold_wave_incident(
        "race-mem",
        ColdWaveProposeRequest(zone_id="Z_EAST", operational_state=ZoneOperationalState.UNAVAILABLE),
        store=store,
    ).proposal
    assert prop is not None

    barrier = threading.Barrier(2)

    def _try_approve() -> str:
        barrier.wait()
        try:
            approve_cold_wave_proposal(
                "race-mem",
                ColdWaveDecisionRequest(
                    proposal_id=prop.proposal_id,
                    expected_version=1,
                    expected_revision=2,
                ),
                store=store,
            )
            return "APPROVED"
        except (OptimisticConcurrencyError, ProposalNotFoundError):
            return "CONFLICT"

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda _: _try_approve(), range(2)))

    assert sorted(outcomes) == ["APPROVED", "CONFLICT"]
    final_plan = get_stored_plan("race-mem", store=store)
    assert final_plan.pending_cold_wave_proposal is None
    assert final_plan.revision == 3


# --- Mocked DynamoDB conditional writes & Legacy StoredSeatingPlan compatibility ---


def test_dynamodb_cold_wave_lifecycle_conditional_writes_and_conflicts():
    ddb_client = StrictMockDynamoDBClient()
    store = DynamoDBPlanStore(table_name="shaadi-cw-test", dynamodb_client=ddb_client)
    venue = _make_dual_wing_venue()
    guests = _make_guests()

    v1 = create_stored_plan(CreatePlanRequest(plan_id="ddb-cw-1", venue=venue, guests=guests), store=store)
    assert v1.version == 1 and v1.revision == 1
    assert "pending_proposal_id" not in ddb_client.items["ddb-cw-1"]

    # Propose incident -> sets pending_proposal_id, revision=2, version=1
    p_resp = propose_cold_wave_incident(
        "ddb-cw-1",
        ColdWaveProposeRequest(zone_id="Z_EAST", operational_state=ZoneOperationalState.HEATER_FAILURE),
        store=store,
    )
    assert p_resp.proposal_created is True
    assert p_resp.proposal is not None
    assert "attribute_not_exists(#ppid)" in (ddb_client.last_condition or "")
    assert ddb_client.items["ddb-cw-1"]["revision"]["N"] == "2"
    assert ddb_client.items["ddb-cw-1"]["pending_proposal_id"]["S"] == p_resp.proposal.proposal_id

    # Simulated concurrent stale revision write rejected by DynamoDB condition expression
    stale_snapshot = v1.model_copy(deep=True, update={"revision": 2})
    with pytest.raises(OptimisticConcurrencyError):
        store.save_plan(
            stale_snapshot,
            expected_version=1,
            expected_revision=1,
            require_no_pending_proposal=True,
        )

    # Reject proposal -> clears pending_proposal_id, revision=3, version=1
    rejected = reject_cold_wave_proposal(
        "ddb-cw-1",
        ColdWaveDecisionRequest(
            proposal_id=p_resp.proposal.proposal_id,
            expected_version=1,
            expected_revision=2,
        ),
        store=store,
    )
    assert rejected.version == 1 and rejected.revision == 3
    assert "pending_proposal_id" not in ddb_client.items["ddb-cw-1"]

    # Propose again -> revision=4, approve -> clears pending_proposal_id, checks #ppid, bumps version & revision=5
    p2 = propose_cold_wave_incident(
        "ddb-cw-1",
        ColdWaveProposeRequest(zone_id="Z_EAST", operational_state=ZoneOperationalState.UNAVAILABLE),
        store=store,
    ).proposal
    assert p2 is not None
    approved = approve_cold_wave_proposal(
        "ddb-cw-1",
        ColdWaveDecisionRequest(proposal_id=p2.proposal_id, expected_version=1, expected_revision=4),
        store=store,
    )
    assert "#ppid = :expected_proposal_id" in (ddb_client.last_condition or "")
    assert approved.revision == 5
    assert approved.pending_cold_wave_proposal is None
    assert "pending_proposal_id" not in ddb_client.items["ddb-cw-1"]


def test_legacy_stored_plan_without_revision_or_pending_proposal_compatibility():
    venue = _make_dual_wing_venue()
    guests = [Guest(guest_id="G1", name="Legacy One"), Guest(guest_id="G2", name="Legacy Two")]
    mem = InMemoryPlanStore()
    modern = create_stored_plan(CreatePlanRequest(plan_id="legacy-compat", venue=venue, guests=guests), store=mem)

    # Simulate legacy serialized plan missing revision and pending_cold_wave_proposal
    legacy_dict = json.loads(modern.model_dump_json())
    del legacy_dict["revision"]
    del legacy_dict["pending_cold_wave_proposal"]
    restored = StoredSeatingPlan.model_validate_json(json.dumps(legacy_dict))
    assert restored.revision == 1
    assert restored.pending_cold_wave_proposal is None

    # Simulate pre-Phase-3 DynamoDB row missing top-level revision and pending_proposal_id
    ddb_client = StrictMockDynamoDBClient()
    ddb_store = DynamoDBPlanStore(table_name="shaadi-legacy", dynamodb_client=ddb_client)
    ddb_client.items["legacy-compat"] = {
        "plan_id": {"S": "legacy-compat"},
        "version": {"N": "1"},
        "venue_id": {"S": venue.venue_id},
        "active_guest_count": {"N": "2"},
        "created_at": {"S": restored.created_at.isoformat()},
        "updated_at": {"S": restored.updated_at.isoformat()},
        "plan_json": {"S": json.dumps(legacy_dict)},
    }
    loaded = get_stored_plan("legacy-compat", store=ddb_store)
    assert loaded.plan_id == "legacy-compat"
    assert loaded.revision == 1
    assert loaded.pending_cold_wave_proposal is None

    # Transitioning legacy plan to pending Cold Wave proposal succeeds cleanly
    prop_resp = propose_cold_wave_incident(
        "legacy-compat",
        ColdWaveProposeRequest(zone_id="Z_EAST", operational_state=ZoneOperationalState.HEATER_FAILURE),
        store=ddb_store,
    )
    assert prop_resp.proposal_created is True
    assert prop_resp.current_revision == 2


# --- Phase 3 Hardening tests ---


def test_zero_movement_approval_exports_have_distinct_revision_identities(client: TestClient, monkeypatch):
    fake_s3 = FakeS3Client()
    s3_svc = S3StorageService(bucket_name="test-cw-exports", s3_client=fake_s3)
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: s3_svc)

    venue = _make_dual_wing_venue()
    guests = [Guest(guest_id="S1", name="Std One"), Guest(guest_id="S2", name="Std Two")]
    create_resp = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "exp-zero-cw",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    )
    assert create_resp.status_code == 201

    # Export JSON before Cold Wave approval (v1, r1)
    exp_before = client.post(
        "/api/v1/seating/plans/exp-zero-cw/export",
        json={"format": "json", "include_presigned_url": False},
    )
    assert exp_before.status_code == 200
    before_meta = exp_before.json()
    assert before_meta["version"] == 1
    assert before_meta["revision"] == 1
    assert before_meta["s3_key"].startswith("exports/exp-zero-cw/v1/r1_")

    # Propose & approve a zero-move zone-state change on Z_NEUT (version stays 1, revision -> 3)
    prop = client.post(
        "/api/v1/seating/plans/exp-zero-cw/cold-wave/propose",
        json={"zone_id": "Z_NEUT", "operational_state": "REDUCED_HEATING"},
    ).json()["proposal"]
    assert prop is not None
    approved = client.post(
        "/api/v1/seating/plans/exp-zero-cw/cold-wave/approve",
        json={"proposal_id": prop["proposal_id"], "expected_version": 1, "expected_revision": 2},
    ).json()
    assert approved["version"] == 1
    assert approved["revision"] == 3

    # Export JSON after approval (still v1, now r3)
    exp_after = client.post(
        "/api/v1/seating/plans/exp-zero-cw/export",
        json={"format": "json", "include_presigned_url": False},
    )
    assert exp_after.status_code == 200
    after_meta = exp_after.json()
    assert after_meta["version"] == 1
    assert after_meta["revision"] == 3
    assert after_meta["s3_key"].startswith("exports/exp-zero-cw/v1/r3_")
    assert after_meta["s3_key"] != before_meta["s3_key"]

    # Both exports remain independently downloadable with exact zone states preserved
    dl_before = client.get(
        "/api/v1/seating/plans/exp-zero-cw/exports/download",
        params={"s3_key": before_meta["s3_key"], "mode": "stream"},
    )
    dl_after = client.get(
        "/api/v1/seating/plans/exp-zero-cw/exports/download",
        params={"s3_key": after_meta["s3_key"], "mode": "stream"},
    )
    assert dl_before.status_code == 200 and dl_after.status_code == 200
    assert dl_before.json()["revision"] == 1
    assert next(z for z in dl_before.json()["venue"]["zones"] if z["zone_id"] == "Z_NEUT")["operational_state"] == "NORMAL"
    assert dl_after.json()["revision"] == 3
    assert next(z for z in dl_after.json()["venue"]["zones"] if z["zone_id"] == "Z_NEUT")["operational_state"] == "REDUCED_HEATING"


def test_unguarded_save_plan_rejected_in_both_inmemory_and_dynamodb():
    venue = _make_dual_wing_venue()
    guests = [Guest(guest_id="G1", name="One"), Guest(guest_id="G2", name="Two")]

    mem_store = InMemoryPlanStore()
    ddb_client = StrictMockDynamoDBClient()
    ddb_store = DynamoDBPlanStore(table_name="shaadi-contract", dynamodb_client=ddb_client)

    for idx, store in enumerate((mem_store, ddb_store)):
        pid = f"contract-plan-{idx}"
        v1 = create_stored_plan(CreatePlanRequest(plan_id=pid, venue=venue, guests=guests), store=store)

        # Unguarded update with version=2, revision=2 and omitted expected_version/expected_revision must fail!
        v2_unguarded = v1.model_copy(deep=True, update={"version": 2, "revision": 2})
        with pytest.raises(OptimisticConcurrencyError):
            store.save_plan(v2_unguarded)

        # Unguarded creation with version=2 on nonexistent plan must also fail!
        v2_new = v1.model_copy(deep=True, update={"plan_id": f"new-v2-{idx}", "version": 2, "revision": 2})
        with pytest.raises(OptimisticConcurrencyError):
            store.save_plan(v2_new)

        # Stored plan remains untouched at v1, r1
        stored = get_stored_plan(pid, store=store)
        assert stored.version == 1
        assert stored.revision == 1

        # Guarded update succeeds cleanly
        store.save_plan(v2_unguarded, expected_version=1, expected_revision=1)
        assert get_stored_plan(pid, store=store).version == 2


def test_approval_strict_exact_post_proposal_revision_check():
    store = InMemoryPlanStore()
    venue = _make_dual_wing_venue()
    guests = _make_guests()
    create_stored_plan(CreatePlanRequest(plan_id="exact-rev", venue=venue, guests=guests), store=store)

    prop = propose_cold_wave_incident(
        "exact-rev",
        ColdWaveProposeRequest(zone_id="Z_EAST", operational_state=ZoneOperationalState.UNAVAILABLE),
        store=store,
    ).proposal
    assert prop is not None
    assert prop.base_revision == 1

    # Simulate unexpected intervening revision bump (revision=3 while proposal.base_revision=1)
    mid = get_stored_plan("exact-rev", store=store)
    intervened = mid.model_copy(deep=True, update={"revision": 3})
    store.save_plan(intervened, expected_version=1, expected_revision=2)

    with pytest.raises(OptimisticConcurrencyError, match="invalid lifecycle revision state"):
        approve_cold_wave_proposal(
            "exact-rev",
            ColdWaveDecisionRequest(
                proposal_id=prop.proposal_id,
                expected_version=1,
                expected_revision=3,
            ),
            store=store,
        )
    # State untouched
    still = get_stored_plan("exact-rev", store=store)
    assert still.version == 1
    assert still.revision == 3
    assert still.pending_cold_wave_proposal is not None

    # Stale base_version check also rejects without mutating
    mid_v = mid.model_copy(deep=True, update={"version": 2, "revision": 2})
    store.save_plan(mid_v, expected_version=1, expected_revision=3)
    with pytest.raises(OptimisticConcurrencyError):
        approve_cold_wave_proposal(
            "exact-rev",
            ColdWaveDecisionRequest(proposal_id=prop.proposal_id, expected_version=2, expected_revision=2),
            store=store,
        )
    assert get_stored_plan("exact-rev", store=store).pending_cold_wave_proposal is not None


def test_concurrent_races_propose_vs_propose_approve_vs_reject_and_rsvp_vs_propose():
    store = InMemoryPlanStore()
    venue = _make_dual_wing_venue()
    guests = _make_guests()

    # 1. Two simultaneous proposal generations
    p_init = create_stored_plan(CreatePlanRequest(plan_id="race-propose", venue=venue, guests=guests), store=store)
    orig_map = {a.guest_id: a.table_id for a in p_init.assignments}
    b1 = threading.Barrier(2)

    def _propose_worker(zone_id: str) -> tuple[str, Optional[str]]:
        b1.wait()
        try:
            res = propose_cold_wave_incident(
                "race-propose",
                ColdWaveProposeRequest(
                    zone_id=zone_id,
                    operational_state=ZoneOperationalState.HEATER_FAILURE,
                    expected_revision=1,
                ),
                store=store,
            )
            return ("WON", res.proposal.proposal_id if res.proposal else None)
        except OptimisticConcurrencyError:
            return ("CONFLICT", None)

    with ThreadPoolExecutor(max_workers=2) as pool:
        prop_results = list(pool.map(_propose_worker, ["Z_EAST", "Z_WEST"]))

    won = [r for r in prop_results if r[0] == "WON"]
    conflicts = [r for r in prop_results if r[0] == "CONFLICT"]
    assert len(won) == 1 and len(conflicts) == 1
    after_prop = get_stored_plan("race-propose", store=store)
    assert after_prop.revision == 2
    assert after_prop.version == 1
    assert after_prop.pending_cold_wave_proposal is not None
    assert after_prop.pending_cold_wave_proposal.proposal_id == won[0][1]
    assert {a.guest_id: a.table_id for a in after_prop.assignments} == orig_map

    # 2. Simultaneous approval and rejection of the same proposal
    winning_pid = after_prop.pending_cold_wave_proposal.proposal_id
    b2 = threading.Barrier(2)

    def _decide_worker(action: str) -> str:
        b2.wait()
        req = ColdWaveDecisionRequest(
            proposal_id=winning_pid,
            expected_version=1,
            expected_revision=2,
        )
        try:
            if action == "approve":
                approve_cold_wave_proposal("race-propose", req, store=store)
                return "APPROVED"
            reject_cold_wave_proposal("race-propose", req, store=store)
            return "REJECTED"
        except (OptimisticConcurrencyError, ProposalNotFoundError):
            return "CONFLICT"

    with ThreadPoolExecutor(max_workers=2) as pool:
        dec_results = list(pool.map(_decide_worker, ["approve", "reject"]))

    winners = [r for r in dec_results if r in ("APPROVED", "REJECTED")]
    dec_conflicts = [r for r in dec_results if r == "CONFLICT"]
    assert len(winners) == 1 and len(dec_conflicts) == 1
    after_dec = get_stored_plan("race-propose", store=store)
    assert after_dec.revision == 3
    assert after_dec.pending_cold_wave_proposal is None
    if winners[0] == "REJECTED":
        assert after_dec.version == 1
        assert {a.guest_id: a.table_id for a in after_dec.assignments} == orig_map
    else:
        assert after_dec.version in (1, 2)

    # 3. RSVP staging racing with proposal generation (both simultaneous start + mid-solve RSVP race)
    rsvp_plan = create_stored_plan(CreatePlanRequest(plan_id="race-rsvp-cw", venue=venue, guests=guests), store=store)
    rsvp_orig_map = {a.guest_id: a.table_id for a in rsvp_plan.assignments}
    b3 = threading.Barrier(2)

    def _rsvp_or_propose(mode: str) -> str:
        b3.wait()
        try:
            if mode == "rsvp":
                stage_rsvp_changes(
                    "race-rsvp-cw",
                    RsvpChangeRequest(add_guests=[Guest(guest_id="NEW_R", name="New Arrival")]),
                    expected_revision=1,
                    store=store,
                )
                return "RSVP_STAGED"
            propose_cold_wave_incident(
                "race-rsvp-cw",
                ColdWaveProposeRequest(
                    zone_id="Z_EAST",
                    operational_state=ZoneOperationalState.UNAVAILABLE,
                    expected_revision=1,
                ),
                store=store,
            )
            return "PROPOSED"
        except OptimisticConcurrencyError:
            return "CONFLICT"

    with ThreadPoolExecutor(max_workers=2) as pool:
        r3 = list(pool.map(_rsvp_or_propose, ["rsvp", "propose"]))

    w3 = [x for x in r3 if x in ("RSVP_STAGED", "PROPOSED")]
    c3 = [x for x in r3 if x == "CONFLICT"]
    assert len(w3) == 1 and len(c3) == 1
    after_r3 = get_stored_plan("race-rsvp-cw", store=store)
    assert after_r3.revision == 2
    assert after_r3.version == 1
    assert {a.guest_id: a.table_id for a in after_r3.assignments} == rsvp_orig_map
    if w3[0] == "RSVP_STAGED":
        assert after_r3.pending_rsvp_changes is not None
        assert after_r3.pending_cold_wave_proposal is None
    else:
        assert after_r3.pending_cold_wave_proposal is not None
        assert after_r3.pending_rsvp_changes is None

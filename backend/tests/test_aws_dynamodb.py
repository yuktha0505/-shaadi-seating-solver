"""Mocked AWS DynamoDB tests for persistence, optimistic concurrency, and error handling."""

from __future__ import annotations

import json
from typing import Any, Dict, Optional

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from app.main import app
from app.models.api_schemas import CreatePlanRequest, ReoptimizePlanRequest
from app.models.domain import (
    ComfortRequirement,
    Guest,
    GuestPreferenceUpdate,
    RsvpChangeRequest,
    Table,
    Venue,
    ZoneType,
)
from app.services.seating_service import (
    create_stored_plan,
    get_stored_plan,
    reoptimize_stored_plan,
    stage_rsvp_changes,
)
from app.storage.base import (
    InMemoryPlanStore,
    OptimisticConcurrencyError,
    StorageServiceError,
)
from app.storage.dynamodb_store import DynamoDBPlanStore


class FakeDynamoDBClient:
    """In-memory mock mimicking boto3 DynamoDB conditional put_item and get_item."""

    def __init__(self) -> None:
        self.items: Dict[str, Dict[str, Any]] = {}
        self.put_calls: int = 0
        self.forced_error: Optional[ClientError] = None

    def put_item(self, **kwargs: Any) -> Dict[str, Any]:
        self.put_calls += 1
        if self.forced_error is not None:
            raise self.forced_error

        item = kwargs["Item"]
        pid = item["plan_id"]["S"]
        cond = kwargs.get("ConditionExpression", "")
        existing = self.items.get(pid)

        if cond == "attribute_not_exists(plan_id)":
            if existing is not None:
                raise ClientError(
                    {"Error": {"Code": "ConditionalCheckFailedException", "Message": "Item exists"}},
                    "PutItem",
                )
        elif "attribute_exists(plan_id) AND #ver = :expected_version" in cond:
            expected_v = kwargs["ExpressionAttributeValues"][":expected_version"]["N"]
            if existing is None or existing["version"]["N"] != expected_v:
                raise ClientError(
                    {"Error": {"Code": "ConditionalCheckFailedException", "Message": "Version mismatch"}},
                    "PutItem",
                )

        self.items[pid] = dict(item)
        return {"ResponseMetadata": {"HTTPStatusCode": 200}}

    def get_item(self, **kwargs: Any) -> Dict[str, Any]:
        if self.forced_error is not None:
            raise self.forced_error
        pid = kwargs["Key"]["plan_id"]["S"]
        found = self.items.get(pid)
        return {"Item": dict(found)} if found is not None else {}


def _make_venue() -> Venue:
    return Venue(
        venue_id="ddb-venue",
        name="Mocked Banquet",
        tables=[
            Table(table_id="T1", capacity=4, zone=ZoneType.WARM_HEATED, wheelchair_accessible=True, has_heating_shelter=True),
            Table(table_id="T2", capacity=4, zone=ZoneType.SHELTERED_NEUTRAL),
        ],
    )


def test_dynamodb_save_retrieve_and_version_increment():
    fake_client = FakeDynamoDBClient()
    store = DynamoDBPlanStore(table_name="shaadi-seating-plans", dynamodb_client=fake_client)
    venue = _make_venue()
    guests = [Guest(guest_id=f"G{i}", name=f"Guest {i}", elderly=(i == 1)) for i in range(1, 5)]

    v1 = create_stored_plan(
        CreatePlanRequest(plan_id="ddb-plan-1", venue=venue, guests=guests),
        store=store,
    )
    assert v1.version == 1

    fetched = get_stored_plan("ddb-plan-1", store=store)
    assert fetched.plan_id == "ddb-plan-1"
    assert fetched.version == 1
    assert len(fetched.assignments) == 4
    assert fetched.venue.venue_id == "ddb-venue"

    res = reoptimize_stored_plan(
        "ddb-plan-1",
        ReoptimizePlanRequest(
            rsvp_changes=RsvpChangeRequest(
                add_guests=[Guest(guest_id="G5", name="Guest 5")],
                cancel_guest_ids=["G4"],
            )
        ),
        store=store,
    )
    assert res.new_version == 2
    assert res.validation_report is not None and res.validation_report.is_hard_valid is True

    v2 = get_stored_plan("ddb-plan-1", store=store)
    assert v2.version == 2
    assert {g.guest_id for g in v2.active_guests} == {"G1", "G2", "G3", "G5"}


def test_dynamodb_optimistic_concurrency_prevents_silent_overwrite():
    fake_client = FakeDynamoDBClient()
    store = DynamoDBPlanStore(table_name="shaadi-seating-plans", dynamodb_client=fake_client)
    venue = _make_venue()
    guests = [Guest(guest_id=f"G{i}", name=f"Guest {i}") for i in range(1, 4)]

    v1 = create_stored_plan(CreatePlanRequest(plan_id="race-plan", venue=venue, guests=guests), store=store)

    # Concurrent duplicate creation fails
    with pytest.raises(OptimisticConcurrencyError):
        store.save_plan(v1, expected_version=None)

    # Client A advances plan to v2
    v2_candidate = v1.model_copy(deep=True, update={"version": 2})
    store.save_plan(v2_candidate, expected_version=1)

    # Client B holding stale v1 attempts concurrent update expecting version=1 -> rejected!
    stale_update = v1.model_copy(deep=True, update={"version": 2})
    with pytest.raises(OptimisticConcurrencyError):
        store.save_plan(stale_update, expected_version=1)

    assert get_stored_plan("race-plan", store=store).version == 2


def test_dynamodb_failed_reoptimization_preserves_previous_plan_without_write():
    fake_client = FakeDynamoDBClient()
    store = DynamoDBPlanStore(table_name="shaadi-seating-plans", dynamodb_client=fake_client)
    venue = _make_venue()  # capacity 8
    guests = [Guest(guest_id=f"G{i}", name=f"Guest {i}") for i in range(1, 7)]

    create_stored_plan(CreatePlanRequest(plan_id="safe-ddb", venue=venue, guests=guests), store=store)
    puts_before = fake_client.put_calls

    # Attempt infeasible +5 guests -> 11 > 8 capacity
    res = reoptimize_stored_plan(
        "safe-ddb",
        ReoptimizePlanRequest(
            rsvp_changes=RsvpChangeRequest(
                add_guests=[Guest(guest_id=f"X{i}", name=f"Extra {i}") for i in range(1, 6)]
            )
        ),
        store=store,
    )
    assert res.validation_status.value == "INFEASIBLE"
    assert res.previous_plan_preserved is True
    assert fake_client.put_calls == puts_before
    assert get_stored_plan("safe-ddb", store=store).version == 1


def test_dynamodb_throttling_and_service_errors_handled():
    fake_client = FakeDynamoDBClient()
    store = DynamoDBPlanStore(table_name="shaadi-seating-plans", dynamodb_client=fake_client)
    venue = _make_venue()
    guests = [Guest(guest_id="G1", name="One")]
    v1 = create_stored_plan(CreatePlanRequest(plan_id="err-plan", venue=venue, guests=guests), store=store)

    fake_client.forced_error = ClientError(
        {"Error": {"Code": "ProvisionedThroughputExceededException", "Message": "Rate exceeded"}},
        "PutItem",
    )
    with pytest.raises(StorageServiceError, match="throttled"):
        store.save_plan(v1.model_copy(update={"version": 2}), expected_version=1)

    fake_client.forced_error = ClientError(
        {"Error": {"Code": "InternalServerError", "Message": "DDB outage"}},
        "GetItem",
    )
    with pytest.raises(StorageServiceError, match="InternalServerError"):
        store.get_plan("err-plan")


def test_api_returns_409_on_dynamodb_concurrency_conflict_and_inmemory_still_works(monkeypatch):
    fake_client = FakeDynamoDBClient()
    ddb_store = DynamoDBPlanStore(table_name="shaadi-seating-plans", dynamodb_client=fake_client)
    monkeypatch.setattr("app.services.seating_service.get_plan_store", lambda: ddb_store)

    client = TestClient(app)
    venue = _make_venue()
    guests = [Guest(guest_id="G1", name="One"), Guest(guest_id="G2", name="Two")]

    r1 = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "api-ddb",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    )
    assert r1.status_code == 201

    # Duplicate plan creation -> 409 Conflict
    r_dup = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "api-ddb",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    )
    assert r_dup.status_code == 409

    # Simulate concurrent version bump right before put_item during /reoptimize -> 409 Conflict
    orig_get = ddb_store.get_plan

    def race_get_plan(pid: str):
        plan = orig_get(pid)
        if plan is not None and pid == "api-ddb":
            # Another concurrent request bumps stored item to version 2 after we read v1
            fake_client.items[pid]["version"]["N"] = "2"
        return plan

    monkeypatch.setattr(ddb_store, "get_plan", race_get_plan)
    r_race = client.post(
        "/api/v1/seating/plans/api-ddb/reoptimize",
        json={"rsvp_changes": {"add_guests": [{"guest_id": "G3", "name": "Three"}]}},
    )
    assert r_race.status_code == 409

    # Confirm InMemoryPlanStore still enforces optimistic concurrency locally
    mem = InMemoryPlanStore()
    v1_mem = create_stored_plan(CreatePlanRequest(plan_id="mem-1", venue=venue, guests=guests), store=mem)
    with pytest.raises(OptimisticConcurrencyError):
        mem.save_plan(v1_mem, expected_version=99)


def test_dynamodb_preserves_partial_update_model_fields_set_and_explicit_nulls():
    fake_client = FakeDynamoDBClient()
    store = DynamoDBPlanStore(table_name="shaadi-seating-plans", dynamodb_client=fake_client)
    venue = _make_venue()
    guests = [
        Guest(
            guest_id="G1",
            name="Elder One",
            elderly=True,
            vip=True,
            family_group_id="FAM_1",
            companion_group_id="COMP_1",
        ),
        Guest(
            guest_id="G2",
            name="Partner Two",
            family_group_id="FAM_2",
            companion_group_id="COMP_1",
        ),
        Guest(
            guest_id="G3",
            name="Partner Three",
            family_group_id="FAM_3",
            companion_group_id="COMP_1",
        ),
    ]
    create_stored_plan(CreatePlanRequest(plan_id="ddb-partial-upd", venue=venue, guests=guests), store=store)

    staged = stage_rsvp_changes(
        "ddb-partial-upd",
        RsvpChangeRequest(
            update_guests=[
                GuestPreferenceUpdate(
                    guest_id="G1",
                    comfort_requirement=ComfortRequirement.REQUIRES_WARM,
                    family_group_id=None,
                ),
                GuestPreferenceUpdate(guest_id="G2", companion_group_id=None),
            ]
        ),
        expected_revision=1,
        store=store,
    )
    assert staged.current_revision == 2

    # Inspect persisted DynamoDB JSON snapshot: unset fields absent, explicit nulls present
    persisted_payload = json.loads(fake_client.items["ddb-partial-upd"]["plan_json"]["S"])
    upd_raw = {u["guest_id"]: u for u in persisted_payload["pending_rsvp_changes"]["update_guests"]}
    assert set(upd_raw["G1"].keys()) == {"guest_id", "comfort_requirement", "family_group_id"}
    assert upd_raw["G1"]["family_group_id"] is None
    assert set(upd_raw["G2"].keys()) == {"guest_id", "companion_group_id"}
    assert upd_raw["G2"]["companion_group_id"] is None

    # Deserialize from DynamoDB and verify model_fields_set fidelity
    reloaded = get_stored_plan("ddb-partial-upd", store=store)
    assert reloaded.pending_rsvp_changes is not None
    upd_models = {u.guest_id: u for u in reloaded.pending_rsvp_changes.update_guests}
    assert upd_models["G1"].model_fields_set == {"guest_id", "comfort_requirement", "family_group_id"}
    assert upd_models["G2"].model_fields_set == {"guest_id", "companion_group_id"}

    # Merge retrieved partial updates with a new G3 update, stage again, and reoptimize cleanly
    staged_next = stage_rsvp_changes(
        "ddb-partial-upd",
        RsvpChangeRequest(
            update_guests=[
                upd_models["G1"],
                upd_models["G2"],
                GuestPreferenceUpdate(
                    guest_id="G3",
                    comfort_requirement=ComfortRequirement.PREFERS_SHELTERED,
                ),
            ]
        ),
        expected_revision=2,
        store=store,
    )
    assert staged_next.current_revision == 3

    reopt = reoptimize_stored_plan(
        "ddb-partial-upd",
        ReoptimizePlanRequest(expected_revision=3, minimize_movement=True),
        store=store,
    )
    assert reopt.new_version == 2
    assert reopt.plan is not None
    assert reopt.plan.revision == 4
    by_id = {g.guest_id: g for g in reopt.plan.active_guests}
    assert by_id["G1"].comfort_requirement == ComfortRequirement.REQUIRES_WARM
    assert by_id["G1"].family_group_id is None
    assert by_id["G1"].elderly is True
    assert by_id["G1"].vip is True
    assert by_id["G1"].companion_group_id == "COMP_1"
    assert by_id["G2"].companion_group_id is None
    assert by_id["G2"].family_group_id == "FAM_2"
    assert by_id["G3"].comfort_requirement == ComfortRequirement.PREFERS_SHELTERED
    assert by_id["G3"].companion_group_id == "COMP_1"

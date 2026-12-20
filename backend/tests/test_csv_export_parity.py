"""Tests for Step 4.3B.4 backend CSV export parity with physical zones, Cold Wave state, and guest metadata."""

from __future__ import annotations

import csv
import io
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models.domain import (
    ComfortRequirement,
    Guest,
    PlanValidationReport,
    SeatingAssignment,
    SeatingPreference,
    StoredSeatingPlan,
    Table,
    ValidationStatus,
    Venue,
    VenueZone,
    ZoneOperationalState,
    ZoneType,
)
from app.services.csv_guests import export_plan_to_csv
from app.storage.base import get_plan_store
from app.storage.s3_service import S3StorageService
from tests.test_aws_s3_and_api import FakeS3Client


@pytest.fixture(autouse=True)
def clean_store():
    get_plan_store().clear()
    yield
    get_plan_store().clear()


def _dual_warm_venue() -> Venue:
    return Venue(
        venue_id="dual-warm-hall",
        name="Dual Warm Pavilion",
        default_max_wheelchairs_per_accessible_table=2,
        zones=[
            VenueZone(
                zone_id="north_wing",
                name="North Heated Wing",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.NORMAL,
            ),
            VenueZone(
                zone_id="south_wing",
                name="South Heated Wing",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.NORMAL,
            ),
            VenueZone(
                zone_id="west_veranda",
                name="West Sheltered Veranda",
                thermal_classification=ZoneType.SHELTERED_NEUTRAL,
                operational_state=ZoneOperationalState.REDUCED_HEATING,
            ),
        ],
        tables=[
            Table(
                table_id="T_NORTH",
                label="North Table 1",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="north_wing",
                wheelchair_accessible=True,
                max_wheelchairs=2,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T_SOUTH",
                label="South Table 1",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                zone_id="south_wing",
                wheelchair_accessible=True,
                max_wheelchairs=2,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T_WEST",
                label="West Veranda 1",
                capacity=4,
                zone=ZoneType.SHELTERED_NEUTRAL,
                zone_id="west_veranda",
                wheelchair_accessible=False,
                has_heating_shelter=False,
            ),
        ],
    )


def test_csv_export_preserves_distinct_physical_warm_zones_revision_and_guest_metadata():
    venue = _dual_warm_venue()
    guests = [
        Guest(
            guest_id="G_N1",
            name="Dadi Kamla",
            elderly=True,
            wheelchair_required=True,
            vip=True,
            family_group_id="FAM_KAPOOR",
            companion_group_id="COMP_ALPHA",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            preferences=SeatingPreference(pinned_table_id="T_NORTH"),
        ),
        Guest(
            guest_id="G_N2",
            name="Aarav Kapoor",
            family_group_id="FAM_KAPOOR",
            companion_group_id="COMP_ALPHA",
            comfort_requirement=ComfortRequirement.COLD_SENSITIVE,
        ),
        Guest(
            guest_id="G_S1",
            name="Nani Asha",
            elderly=True,
            family_group_id="FAM_MEHTA",
            companion_group_id="COMP_BETA",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            preferences=SeatingPreference(pinned_table_id="T_SOUTH"),
        ),
        Guest(
            guest_id="G_S2",
            name="Kabir Mehta",
            family_group_id="FAM_MEHTA",
            companion_group_id="COMP_BETA",
            comfort_requirement=ComfortRequirement.PREFERS_SHELTERED,
        ),
        Guest(
            guest_id="G_W1",
            name="Riya Sen",
            comfort_requirement=ComfortRequirement.STANDARD,
            preferences=SeatingPreference(pinned_table_id="T_WEST"),
        ),
    ]

    plan = StoredSeatingPlan(
        plan_id="plan-parity-1",
        version=3,
        revision=7,
        venue=venue,
        active_guests=guests,
        assignments=[
            SeatingAssignment(
                guest_id="G_N1",
                guest_name="Dadi Kamla",
                table_id="T_NORTH",
                table_label="North Table 1",
                zone=ZoneType.WARM_HEATED,
                rationale=["Pinned to north wing"],
            ),
            SeatingAssignment(
                guest_id="G_N2",
                guest_name="Aarav Kapoor",
                table_id="T_NORTH",
                table_label="North Table 1",
                zone=ZoneType.WARM_HEATED,
                rationale=["Companion co-location"],
            ),
            SeatingAssignment(
                guest_id="G_S1",
                guest_name="Nani Asha",
                table_id="T_SOUTH",
                table_label="South Table 1",
                zone=ZoneType.WARM_HEATED,
                rationale=["Pinned to south wing"],
            ),
            SeatingAssignment(
                guest_id="G_S2",
                guest_name="Kabir Mehta",
                table_id="T_SOUTH",
                table_label="South Table 1",
                zone=ZoneType.WARM_HEATED,
                rationale=["Companion co-location"],
            ),
            SeatingAssignment(
                guest_id="G_W1",
                guest_name="Riya Sen",
                table_id="T_WEST",
                table_label="West Veranda 1",
                zone=ZoneType.SHELTERED_NEUTRAL,
                rationale=["Standard assignment"],
            ),
        ],
        validation_report=PlanValidationReport(
            status=ValidationStatus.VALID,
            is_hard_valid=True,
            hard_violation_count=0,
            soft_violation_count=0,
            total_guests_checked=5,
            total_tables_used=3,
        ),
    )

    csv_text = export_plan_to_csv(plan).decode("utf-8")
    reader = csv.DictReader(io.StringIO(csv_text))
    rows = list(reader)

    expected_columns = [
        "plan_id",
        "version",
        "revision",
        "guest_id",
        "guest_name",
        "table_id",
        "table_label",
        "zone",
        "zone_id",
        "zone_name",
        "operational_state",
        "elderly",
        "wheelchair_required",
        "vip",
        "comfort_requirement",
        "family_group_id",
        "companion_group_id",
        "rationale",
    ]
    assert reader.fieldnames == expected_columns
    assert len(rows) == 5

    by_id = {row["guest_id"]: row for row in rows}

    # Both warm physical zones retain distinct zone_id and zone_name despite identical thermal zone
    assert by_id["G_N1"]["zone"] == "warm_heated"
    assert by_id["G_N1"]["zone_id"] == "north_wing"
    assert by_id["G_N1"]["zone_name"] == "North Heated Wing"
    assert by_id["G_N1"]["operational_state"] == "NORMAL"
    assert by_id["G_N1"]["comfort_requirement"] == "REQUIRES_WARM"
    assert by_id["G_N1"]["family_group_id"] == "FAM_KAPOOR"
    assert by_id["G_N1"]["companion_group_id"] == "COMP_ALPHA"
    assert by_id["G_N1"]["plan_id"] == "plan-parity-1"
    assert by_id["G_N1"]["version"] == "3"
    assert by_id["G_N1"]["revision"] == "7"
    assert by_id["G_N1"]["elderly"] == "True"
    assert by_id["G_N1"]["wheelchair_required"] == "True"
    assert by_id["G_N1"]["vip"] == "True"
    assert by_id["G_N1"]["rationale"] == "Pinned to north wing"

    assert by_id["G_S1"]["zone"] == "warm_heated"
    assert by_id["G_S1"]["zone_id"] == "south_wing"
    assert by_id["G_S1"]["zone_name"] == "South Heated Wing"
    assert by_id["G_S1"]["operational_state"] == "NORMAL"
    assert by_id["G_S1"]["comfort_requirement"] == "REQUIRES_WARM"
    assert by_id["G_S1"]["family_group_id"] == "FAM_MEHTA"
    assert by_id["G_S1"]["companion_group_id"] == "COMP_BETA"

    assert by_id["G_N2"]["comfort_requirement"] == "COLD_SENSITIVE"
    assert by_id["G_S2"]["comfort_requirement"] == "PREFERS_SHELTERED"
    assert by_id["G_W1"]["comfort_requirement"] == "STANDARD"
    assert by_id["G_W1"]["zone"] == "sheltered_neutral"
    assert by_id["G_W1"]["zone_id"] == "west_veranda"
    assert by_id["G_W1"]["zone_name"] == "West Sheltered Veranda"
    assert by_id["G_W1"]["operational_state"] == "REDUCED_HEATING"
    assert by_id["G_W1"]["family_group_id"] == ""
    assert by_id["G_W1"]["companion_group_id"] == ""


def test_csv_export_serializes_all_operational_states_unassigned_guests_and_missing_fields_without_fabrication():
    venue = Venue(
        venue_id="states-venue",
        name="All States Courtyard",
        zones=[
            VenueZone(
                zone_id="z_norm",
                name="Normal Pavilion",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.NORMAL,
            ),
            VenueZone(
                zone_id="z_red",
                name="Reduced Hall",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.REDUCED_HEATING,
            ),
            VenueZone(
                zone_id="z_fail",
                name="Failed Tent",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.HEATER_FAILURE,
            ),
            VenueZone(
                zone_id="z_unavail",
                name="Closed Deck",
                thermal_classification=ZoneType.COLD_DRAUGHT,
                operational_state=ZoneOperationalState.UNAVAILABLE,
            ),
        ],
        tables=[
            Table(table_id="T_NORM", label="Normal Table", capacity=4, zone=ZoneType.WARM_HEATED, zone_id="z_norm"),
            Table(table_id="T_RED", label="Reduced Table", capacity=4, zone=ZoneType.WARM_HEATED, zone_id="z_red"),
            Table(table_id="T_FAIL", label="Failed Table", capacity=4, zone=ZoneType.WARM_HEATED, zone_id="z_fail"),
            Table(table_id="T_UNAVAIL", label="Unavailable Table", capacity=4, zone=ZoneType.COLD_DRAUGHT, zone_id="z_unavail"),
        ],
    )
    # Append an unlinked table via model_construct to verify missing zone_id is never fabricated.
    unlinked_table = Table.model_construct(
        table_id="T_UNLINKED",
        label=None,
        capacity=4,
        zone=ZoneType.WARM_HEATED,
        zone_id=None,
        wheelchair_accessible=False,
        max_wheelchairs=None,
        has_heating_shelter=True,
        draught_exposed=False,
    )
    venue_with_unlinked = venue.model_copy(update={"tables": [*venue.tables, unlinked_table]})

    guests = [
        Guest(guest_id="G1", name="One", comfort_requirement=ComfortRequirement.REQUIRES_WARM),
        Guest(guest_id="G2", name="Two", comfort_requirement=ComfortRequirement.COLD_SENSITIVE),
        Guest(guest_id="G3", name="Three", comfort_requirement=ComfortRequirement.PREFERS_SHELTERED),
        Guest(guest_id="G4", name="Four", comfort_requirement=ComfortRequirement.STANDARD),
        Guest(guest_id="G5", name="Five Unlinked", comfort_requirement=ComfortRequirement.STANDARD),
        Guest(
            guest_id="G6",
            name="Unassigned Guest",
            elderly=True,
            comfort_requirement=ComfortRequirement.COLD_SENSITIVE,
            family_group_id=None,
            companion_group_id=None,
        ),
    ]

    plan = StoredSeatingPlan(
        plan_id="plan-states",
        version=1,
        revision=2,
        venue=venue,
        active_guests=guests,
        assignments=[
            SeatingAssignment(guest_id="G1", guest_name="One", table_id="T_NORM", table_label=None, zone=ZoneType.WARM_HEATED),
            SeatingAssignment(guest_id="G2", guest_name="Two", table_id="T_RED", table_label="Reduced Table", zone=ZoneType.WARM_HEATED),
            SeatingAssignment(guest_id="G3", guest_name="Three", table_id="T_FAIL", table_label="Failed Table", zone=ZoneType.WARM_HEATED),
            SeatingAssignment(guest_id="G4", guest_name="Four", table_id="T_UNAVAIL", table_label="Unavailable Table", zone=ZoneType.COLD_DRAUGHT),
            SeatingAssignment(guest_id="G5", guest_name="Five Unlinked", table_id="T_UNLINKED", table_label=None, zone=ZoneType.WARM_HEATED),
        ],
        validation_report=PlanValidationReport(
            status=ValidationStatus.VALID,
            is_hard_valid=True,
            hard_violation_count=0,
            soft_violation_count=0,
            total_guests_checked=6,
            total_tables_used=5,
        ),
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    ).model_copy(update={"venue": venue_with_unlinked})

    rows = list(csv.DictReader(io.StringIO(export_plan_to_csv(plan).decode("utf-8"))))
    by_id = {row["guest_id"]: row for row in rows}
    assert len(rows) == 6

    assert by_id["G1"]["operational_state"] == "NORMAL"
    assert by_id["G1"]["table_label"] == "Normal Table"  # resolved from table when assignment label omitted
    assert by_id["G2"]["operational_state"] == "REDUCED_HEATING"
    assert by_id["G3"]["operational_state"] == "HEATER_FAILURE"
    assert by_id["G4"]["operational_state"] == "UNAVAILABLE"

    # Unlinked table never fabricates physical zone_id, zone_name, or operational_state
    assert by_id["G5"]["table_id"] == "T_UNLINKED"
    assert by_id["G5"]["zone"] == "warm_heated"
    assert by_id["G5"]["zone_id"] == ""
    assert by_id["G5"]["zone_name"] == ""
    assert by_id["G5"]["operational_state"] == ""

    # Unassigned guest serializes cleanly with empty seating & zone fields and intact metadata
    assert by_id["G6"]["table_id"] == ""
    assert by_id["G6"]["table_label"] == ""
    assert by_id["G6"]["zone"] == ""
    assert by_id["G6"]["zone_id"] == ""
    assert by_id["G6"]["zone_name"] == ""
    assert by_id["G6"]["operational_state"] == ""
    assert by_id["G6"]["elderly"] == "True"
    assert by_id["G6"]["comfort_requirement"] == "COLD_SENSITIVE"
    assert by_id["G6"]["family_group_id"] == ""
    assert by_id["G6"]["companion_group_id"] == ""
    assert by_id["G6"]["rationale"] == ""


def test_csv_export_ignores_unapproved_cold_wave_proposal_and_uses_revision_safe_s3_keys(monkeypatch):
    fake_s3 = FakeS3Client()
    s3_svc = S3StorageService(bucket_name="test-cw-csv-exports", s3_client=fake_s3)
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: s3_svc)
    client = TestClient(app)

    venue = _dual_warm_venue()
    guests = [
        Guest(
            guest_id="G1",
            name="Dadi Kamla",
            elderly=True,
            wheelchair_required=True,
            vip=True,
            family_group_id="FAM_A",
            companion_group_id="COMP_1",
            comfort_requirement=ComfortRequirement.REQUIRES_WARM,
            preferences=SeatingPreference(pinned_table_id="T_NORTH"),
        ),
        Guest(
            guest_id="G2",
            name="Rohan A",
            family_group_id="FAM_A",
            companion_group_id="COMP_1",
            comfort_requirement=ComfortRequirement.COLD_SENSITIVE,
        ),
        Guest(
            guest_id="G3",
            name="Meera S",
            comfort_requirement=ComfortRequirement.STANDARD,
            preferences=SeatingPreference(pinned_table_id="T_SOUTH"),
        ),
    ]

    create_resp = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "cw-csv-plan",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    assert created["version"] == 1
    assert created["revision"] == 1

    # Propose Cold Wave heater failure on north_wing; G1/G2 must stay at T_NORTH in active plan
    propose_resp = client.post(
        "/api/v1/seating/plans/cw-csv-plan/cold-wave/propose",
        json={
            "zone_id": "north_wing",
            "operational_state": "HEATER_FAILURE",
            "allow_pin_override": True,
        },
    )
    assert propose_resp.status_code == 200
    prop_body = propose_resp.json()
    assert prop_body["proposal_created"] is True
    assert prop_body["current_revision"] == 2
    proposal = prop_body["proposal"]
    proposed_table_by_guest = {a["guest_id"]: a["table_id"] for a in proposal["proposed_assignments"]}
    assert proposed_table_by_guest["G1"] != "T_NORTH"

    # Export CSV while Cold Wave proposal is still PENDING (v1, r2)
    exp_pending = client.post(
        "/api/v1/seating/plans/cw-csv-plan/export",
        json={"format": "csv", "include_presigned_url": False},
    )
    assert exp_pending.status_code == 200
    pending_meta = exp_pending.json()
    assert pending_meta["version"] == 1
    assert pending_meta["revision"] == 2
    assert pending_meta["s3_key"].startswith("exports/cw-csv-plan/v1/r2_")

    dl_pending = client.get(
        "/api/v1/seating/plans/cw-csv-plan/exports/download",
        params={"s3_key": pending_meta["s3_key"], "mode": "stream"},
    )
    assert dl_pending.status_code == 200
    pending_rows = {r["guest_id"]: r for r in csv.DictReader(io.StringIO(dl_pending.text))}

    # Active-plan assignments and active zone operational_state remain exported (NOT proposal preview!)
    assert pending_rows["G1"]["table_id"] == "T_NORTH"
    assert pending_rows["G1"]["zone_id"] == "north_wing"
    assert pending_rows["G1"]["zone_name"] == "North Heated Wing"
    assert pending_rows["G1"]["operational_state"] == "NORMAL"
    assert pending_rows["G1"]["version"] == "1"
    assert pending_rows["G1"]["revision"] == "2"
    assert pending_rows["G1"]["comfort_requirement"] == "REQUIRES_WARM"
    assert pending_rows["G1"]["companion_group_id"] == "COMP_1"
    assert pending_rows["G3"]["zone_id"] == "south_wing"
    assert pending_rows["G3"]["zone_name"] == "South Heated Wing"

    # Explicitly approve the Cold Wave proposal -> active seating and revision advance (v2, r3)
    approve_resp = client.post(
        "/api/v1/seating/plans/cw-csv-plan/cold-wave/approve",
        json={
            "proposal_id": proposal["proposal_id"],
            "expected_version": 1,
            "expected_revision": 2,
        },
    )
    assert approve_resp.status_code == 200
    approved_plan = approve_resp.json()
    assert approved_plan["version"] == 2
    assert approved_plan["revision"] == 3

    exp_approved = client.post(
        "/api/v1/seating/plans/cw-csv-plan/export",
        json={"format": "csv", "include_presigned_url": False},
    )
    assert exp_approved.status_code == 200
    approved_meta = exp_approved.json()
    assert approved_meta["version"] == 2
    assert approved_meta["revision"] == 3
    assert approved_meta["s3_key"].startswith("exports/cw-csv-plan/v2/r3_")
    assert approved_meta["s3_key"] != pending_meta["s3_key"]

    dl_approved = client.get(
        "/api/v1/seating/plans/cw-csv-plan/exports/download",
        params={"s3_key": approved_meta["s3_key"], "mode": "stream"},
    )
    assert dl_approved.status_code == 200
    approved_rows = {r["guest_id"]: r for r in csv.DictReader(io.StringIO(dl_approved.text))}

    assert approved_rows["G1"]["table_id"] == proposed_table_by_guest["G1"]
    assert approved_rows["G1"]["zone_id"] != "north_wing"
    assert approved_rows["G1"]["version"] == "2"
    assert approved_rows["G1"]["revision"] == "3"
    assert approved_rows["G1"]["comfort_requirement"] == "REQUIRES_WARM"
    assert approved_rows["G1"]["companion_group_id"] == "COMP_1"


def test_csv_export_backward_compatible_with_legacy_synthesized_venue():
    legacy_venue = Venue(
        venue_id="legacy-hall",
        name="Legacy Hall",
        tables=[
            Table(table_id="T1", label="Main Warm", capacity=4, zone=ZoneType.WARM_HEATED),
            Table(table_id="T2", label="Main Cold", capacity=4, zone=ZoneType.COLD_DRAUGHT),
        ],
    )
    guest = Guest(guest_id="G1", name="Legacy Guest")
    plan = StoredSeatingPlan(
        plan_id="legacy-plan",
        venue=legacy_venue,
        version=1,
        active_guests=[guest],
        assignments=[
            SeatingAssignment(
                guest_id="G1",
                guest_name="Legacy Guest",
                table_id="T1",
                table_label="Main Warm",
                zone=ZoneType.WARM_HEATED,
            )
        ],
        validation_report=PlanValidationReport(
            status=ValidationStatus.VALID,
            is_hard_valid=True,
            hard_violation_count=0,
            soft_violation_count=0,
            total_guests_checked=1,
            total_tables_used=1,
        ),
    )

    rows = list(csv.DictReader(io.StringIO(export_plan_to_csv(plan).decode("utf-8"))))
    assert len(rows) == 1
    row = rows[0]
    assert row["plan_id"] == "legacy-plan"
    assert row["version"] == "1"
    assert row["revision"] == "1"
    assert row["zone"] == "warm_heated"
    assert row["zone_id"] == "zone_warm_heated"
    assert row["zone_name"] == "Warm Heated Area"
    assert row["operational_state"] == "NORMAL"
    assert row["comfort_requirement"] == "STANDARD"
    assert row["family_group_id"] == ""
    assert row["companion_group_id"] == ""

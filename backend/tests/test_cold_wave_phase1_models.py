"""Cold Wave Phase 1 tests: physical VenueZone models, legacy compatibility, round-trips, and companion validation."""

import json
import pytest
from pydantic import ValidationError

from app.models.domain import (
    ComfortRequirement,
    Guest,
    GuestPreferenceUpdate,
    RsvpChangeRequest,
    SeatingPreference,
    StoredSeatingPlan,
    Table,
    Venue,
    VenueZone,
    ZoneOperationalState,
    ZoneType,
    apply_rsvp_changes,
    validate_cross_references,
)
from app.services.csv_guests import parse_guests_from_csv
from app.services.validator import build_seating_plan_from_map, validate_seating_plan


def test_multiple_physical_zones_share_thermal_class_with_independent_states():
    venue = Venue(
        venue_id="dual-wing",
        name="Dual Warm Wing Courtyard",
        zones=[
            VenueZone(
                zone_id="Z_EAST",
                name="East Heated Canopy",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.HEATER_FAILURE,
            ),
            VenueZone(
                zone_id="Z_WEST",
                name="West Heated Canopy",
                thermal_classification=ZoneType.WARM_HEATED,
                operational_state=ZoneOperationalState.NORMAL,
            ),
            VenueZone(
                zone_id="Z_LAWN",
                name="Open Lawn",
                thermal_classification=ZoneType.COLD_DRAUGHT,
                operational_state=ZoneOperationalState.REDUCED_HEATING,
            ),
        ],
        tables=[
            Table(
                table_id="T1",
                capacity=8,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z_EAST",
                has_heating_shelter=True,
            ),
            Table(
                table_id="T2",
                capacity=8,
                zone=ZoneType.WARM_HEATED,
                zone_id="Z_WEST",
                has_heating_shelter=True,
            ),
            Table(
                table_id="T3",
                capacity=8,
                zone=ZoneType.COLD_DRAUGHT,
                zone_id="Z_LAWN",
                draught_exposed=True,
            ),
        ],
    )

    assert len(venue.zones_with_thermal_class(ZoneType.WARM_HEATED)) == 2
    assert venue.get_table_zone(venue.tables[0]).operational_state == ZoneOperationalState.HEATER_FAILURE
    assert venue.get_table_zone(venue.tables[1]).operational_state == ZoneOperationalState.NORMAL
    assert venue.get_zone("Z_LAWN").operational_state == ZoneOperationalState.REDUCED_HEATING


def test_table_to_zone_reference_validation_errors():
    # Unknown zone_id in explicit zones venue
    with pytest.raises(ValidationError, match="unknown zone_id"):
        Venue(
            venue_id="v-bad-ref",
            name="Bad Ref Venue",
            zones=[
                VenueZone(
                    zone_id="Z1",
                    name="Warm",
                    thermal_classification=ZoneType.WARM_HEATED,
                )
            ],
            tables=[Table(table_id="T1", capacity=6, zone=ZoneType.WARM_HEATED, zone_id="Z_MISSING")],
        )

    # Thermal classification mismatch between table.zone and VenueZone.thermal_classification
    with pytest.raises(ValidationError, match="does not match physical zone"):
        Venue(
            venue_id="v-mismatch",
            name="Mismatch Venue",
            zones=[
                VenueZone(
                    zone_id="Z1",
                    name="Cold Wing",
                    thermal_classification=ZoneType.COLD_DRAUGHT,
                )
            ],
            tables=[Table(table_id="T1", capacity=6, zone=ZoneType.WARM_HEATED, zone_id="Z1")],
        )

    # Duplicate zone_id rejected
    with pytest.raises(ValidationError, match="Duplicate zone_id"):
        Venue(
            venue_id="v-dup-zone",
            name="Dup Zone Venue",
            zones=[
                VenueZone(zone_id="Z1", name="A", thermal_classification=ZoneType.WARM_HEATED),
                VenueZone(zone_id="Z1", name="B", thermal_classification=ZoneType.WARM_HEATED),
            ],
            tables=[Table(table_id="T1", capacity=6, zone=ZoneType.WARM_HEATED, zone_id="Z1")],
        )

    # Table sets zone_id when Venue.zones is empty
    with pytest.raises(ValidationError, match="defines no physical zones"):
        Venue(
            venue_id="v-empty-zones",
            name="No Zones",
            tables=[Table(table_id="T1", capacity=6, zone=ZoneType.WARM_HEATED, zone_id="Z1")],
        )


def test_missing_zone_id_compatibility_and_legacy_synthesis():
    # Standalone Table with missing zone_id constructs cleanly
    t = Table(table_id="T1", capacity=6, zone=ZoneType.WARM_HEATED)
    assert t.zone_id is None

    # Legacy Venue payload with no zones and no table zone_ids synthesizes defaults deterministically
    legacy_venue = Venue(
        venue_id="legacy-hall",
        name="Legacy Hall",
        tables=[
            Table(table_id="T1", capacity=6, zone=ZoneType.WARM_HEATED, has_heating_shelter=True),
            Table(table_id="T2", capacity=6, zone=ZoneType.WARM_HEATED, has_heating_shelter=True),
            Table(table_id="T3", capacity=6, zone=ZoneType.COLD_DRAUGHT, draught_exposed=True),
        ],
    )
    assert [z.zone_id for z in legacy_venue.zones] == ["zone_warm_heated", "zone_cold_draught"]
    assert all(z.operational_state == ZoneOperationalState.NORMAL for z in legacy_venue.zones)
    assert legacy_venue.tables[0].zone_id == "zone_warm_heated"
    assert legacy_venue.tables[1].zone_id == "zone_warm_heated"
    assert legacy_venue.tables[2].zone_id == "zone_cold_draught"

    # Explicit physical zones venue rejects a table missing zone_id (never guesses physical wing)
    with pytest.raises(ValidationError, match="missing zone_id"):
        Venue(
            venue_id="explicit-hall",
            name="Explicit Hall",
            zones=[
                VenueZone(zone_id="Z_A", name="Wing A", thermal_classification=ZoneType.WARM_HEATED),
                VenueZone(zone_id="Z_B", name="Wing B", thermal_classification=ZoneType.WARM_HEATED),
            ],
            tables=[Table(table_id="T1", capacity=6, zone=ZoneType.WARM_HEATED)],
        )


def test_serialization_round_trips_and_legacy_stored_plan_readability():
    # Old-style raw JSON payload lacking zones, Table.zone_id, comfort_requirement, companion_group_id
    legacy_venue_dict = {
        "venue_id": "v-old",
        "name": "Old Shamiyana",
        "default_max_wheelchairs_per_accessible_table": 2,
        "tables": [
            {
                "table_id": "T1",
                "capacity": 4,
                "zone": "warm_heated",
                "wheelchair_accessible": True,
                "has_heating_shelter": True,
                "draught_exposed": False,
            }
        ],
    }
    legacy_guest_dict = {
        "guest_id": "G1",
        "name": "Dada",
        "elderly": True,
    }
    venue = Venue.model_validate(legacy_venue_dict)
    guest = Guest.model_validate(legacy_guest_dict)
    # Age alone never auto-infers REQUIRES_WARM / COLD_SENSITIVE
    assert guest.comfort_requirement == ComfortRequirement.STANDARD
    assert guest.companion_group_id is None
    assert venue.zones[0].zone_id == "zone_warm_heated"

    g_map, t_map, _ = validate_cross_references(venue, [guest])
    plan = build_seating_plan_from_map(venue, g_map, t_map, {"G1": "T1"})
    report = validate_seating_plan(venue, [guest], {"G1": "T1"})
    stored = StoredSeatingPlan(
        plan_id="legacy-plan-1",
        version=1,
        venue=venue,
        active_guests=[guest],
        assignments=plan.assignments,
        table_summaries=plan.table_summaries,
        validation_report=report,
    )
    raw_json = stored.model_dump_json()
    restored = StoredSeatingPlan.model_validate_json(raw_json)
    assert restored.venue.zones[0].zone_id == "zone_warm_heated"
    assert restored.venue.tables[0].zone_id == "zone_warm_heated"
    assert restored.active_guests[0].comfort_requirement == ComfortRequirement.STANDARD

    # Simulate Phase 1-3 DynamoDB payload without zones/zone_id keys in JSON
    raw_dict = json.loads(raw_json)
    del raw_dict["venue"]["zones"]
    del raw_dict["venue"]["tables"][0]["zone_id"]
    del raw_dict["active_guests"][0]["comfort_requirement"]
    del raw_dict["active_guests"][0]["companion_group_id"]
    restored_from_phase3 = StoredSeatingPlan.model_validate_json(json.dumps(raw_dict))
    assert restored_from_phase3.venue.zones[0].zone_id == "zone_warm_heated"
    assert restored_from_phase3.active_guests[0].comfort_requirement == ComfortRequirement.STANDARD


def test_sample_venue_migration_has_separate_warm_wings(client, sample_payload):
    venue = Venue.model_validate(sample_payload["venue"])
    guests = [Guest.model_validate(g) for g in sample_payload["guests"]]

    warm_zones = venue.zones_with_thermal_class(ZoneType.WARM_HEATED)
    assert {z.zone_id for z in warm_zones} == {"Z_HEATER_2", "Z_HEATER_3"}

    t2 = next(t for t in venue.tables if t.table_id == "T2")
    t3 = next(t for t in venue.tables if t.table_id == "T3")
    assert t2.zone_id == "Z_HEATER_2"
    assert t3.zone_id == "Z_HEATER_3"
    assert venue.get_table_zone(t2).zone_id != venue.get_table_zone(t3).zone_id

    # Cross-reference validation and /api/v1/demo/sample-event remain intact
    validate_cross_references(venue, guests)
    resp = client.get("/api/v1/demo/sample-event")
    assert resp.status_code == 200
    demo_venue = Venue.model_validate(resp.json()["venue"])
    assert {z.zone_id for z in demo_venue.zones_with_thermal_class(ZoneType.WARM_HEATED)} == {
        "Z_HEATER_2",
        "Z_HEATER_3",
    }


def test_companion_group_and_comfort_domain_validation(small_venue: Venue):
    # Singleton companion group rejected ("missing members")
    solo_comp = Guest(guest_id="G1", name="Dadi", companion_group_id="COMP_1")
    with pytest.raises(ValueError, match="requires at least 2 members"):
        validate_cross_references(small_venue, [solo_comp])

    # Internal incompatibility inside companion group rejected
    c1 = Guest(
        guest_id="G1",
        name="A",
        companion_group_id="COMP_1",
        incompatible_guest_ids=["G2"],
    )
    c2 = Guest(guest_id="G2", name="B", companion_group_id="COMP_1")
    with pytest.raises(ValueError, match="incompatible members"):
        validate_cross_references(small_venue, [c1, c2])

    # Conflicting pinned_table_id inside companion group rejected
    p1 = Guest(
        guest_id="G1",
        name="A",
        companion_group_id="COMP_1",
        preferences=SeatingPreference(pinned_table_id="T_WARM"),
    )
    p2 = Guest(
        guest_id="G2",
        name="B",
        companion_group_id="COMP_1",
        preferences=SeatingPreference(pinned_table_id="T_NEUTRAL"),
    )
    with pytest.raises(ValueError, match="conflicting pinned_table_id"):
        validate_cross_references(small_venue, [p1, p2])

    # Exceeding wheelchair limit (small_venue has max_wheelchairs=1 per accessible table)
    w1 = Guest(guest_id="G1", name="W1", companion_group_id="COMP_WC", wheelchair_required=True)
    w2 = Guest(guest_id="G2", name="W2", companion_group_id="COMP_WC", wheelchair_required=True)
    with pytest.raises(ValueError, match="cannot fit on any eligible table"):
        validate_cross_references(small_venue, [w1, w2])

    # Valid 2-person companion group + RSVP update + CSV parse support
    ok1 = Guest(
        guest_id="G1",
        name="Nani",
        comfort_requirement=ComfortRequirement.REQUIRES_WARM,
        companion_group_id="COMP_OK",
        wheelchair_required=True,
    )
    ok2 = Guest(guest_id="G2", name="Carer", companion_group_id="COMP_OK")
    validate_cross_references(small_venue, [ok1, ok2])

    next_guests, _, _, updated_ids = apply_rsvp_changes(
        small_venue,
        [ok1, ok2],
        RsvpChangeRequest(
            update_guests=[
                GuestPreferenceUpdate(
                    guest_id="G2",
                    comfort_requirement=ComfortRequirement.PREFERS_SHELTERED,
                )
            ]
        ),
    )
    assert updated_ids == {"G2"}
    assert next(g for g in next_guests if g.guest_id == "G2").comfort_requirement == ComfortRequirement.PREFERS_SHELTERED

    csv_bytes = (
        "guest_id,name,elderly,comfort_requirement,companion_group_id\n"
        "C1,Dadi,true,REQUIRES_WARM,CG_A\n"
        "C2,Carer,false,STANDARD,CG_A\n"
    ).encode("utf-8")
    parsed, _ = parse_guests_from_csv(csv_bytes)
    assert parsed[0].comfort_requirement == ComfortRequirement.REQUIRES_WARM
    assert parsed[0].companion_group_id == "CG_A"
    assert parsed[1].companion_group_id == "CG_A"

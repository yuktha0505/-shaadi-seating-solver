"""Tests ensuring the independent validator catches every invalid assignment."""

from app.models.domain import Guest, SeatingPreference, Venue
from app.services.validator import validate_seating_plan


def test_validator_catches_capacity_wheelchair_incompat_and_missing(small_venue: Venue):
    guests = [
        Guest(guest_id="G1", name="WC Elder", wheelchair_required=True, elderly=True),
        Guest(guest_id="G2", name="Uncle A", incompatible_guest_ids=["G3"]),
        Guest(guest_id="G3", name="Uncle B"),
        Guest(guest_id="G4", name="Pinned VIP", preferences=SeatingPreference(pinned_table_id="T_WARM")),
        Guest(guest_id="G5", name="Extra 1"),
        Guest(guest_id="G6", name="Extra 2"),
        Guest(guest_id="G7", name="Unassigned Guest"),
    ]
    # Deliberately invalid map:
    # - G1 (wheelchair) at T_COLD (not accessible + elderly draught!)
    # - G2, G3 (incompatible) both at T_COLD
    # - G4 (pinned T_WARM) placed at T_NEUTRAL
    # - T_COLD has 5 guests > capacity 4 (G1, G2, G3, G5, G6)
    # - G7 omitted (unassigned)
    bad_map = {
        "G1": "T_COLD",
        "G2": "T_COLD",
        "G3": "T_COLD",
        "G4": "T_NEUTRAL",
        "G5": "T_COLD",
        "G6": "T_COLD",
    }
    report = validate_seating_plan(small_venue, guests, bad_map)
    assert report.is_hard_valid is False
    assert report.status.value == "INVALID_HARD_CONSTRAINTS"
    codes = {v.code for v in report.hard_violations}
    assert "UNASSIGNED_GUESTS" in codes
    assert "TABLE_CAPACITY_EXCEEDED" in codes
    assert "WHEELCHAIR_AT_INACCESSIBLE_TABLE" in codes
    assert "INCOMPATIBLE_PAIR_TOGETHER" in codes
    assert "PINNED_TABLE_VIOLATED" in codes


def test_validator_catches_wheelchair_per_table_limit(small_venue: Venue):
    guests = [
        Guest(guest_id="W1", name="WC 1", wheelchair_required=True),
        Guest(guest_id="W2", name="WC 2", wheelchair_required=True),
    ]
    # T_WARM has max_wheelchairs = 1
    report = validate_seating_plan(small_venue, guests, {"W1": "T_WARM", "W2": "T_WARM"})
    assert report.is_hard_valid is False
    assert any(v.code == "WHEELCHAIR_TABLE_LIMIT_EXCEEDED" for v in report.hard_violations)

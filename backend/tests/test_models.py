"""Unit tests for Pydantic domain validation and cross-reference checks."""

import pytest
from pydantic import ValidationError

from app.models.domain import (
    Guest,
    SeatingPreference,
    Table,
    Venue,
    ZoneType,
    validate_cross_references,
)


def test_duplicate_table_ids_rejected():
    with pytest.raises(ValidationError, match="Duplicate table_id"):
        Venue(
            venue_id="v1",
            name="Hall",
            tables=[
                Table(table_id="T1", capacity=6, zone=ZoneType.WARM_HEATED),
                Table(table_id="T1", capacity=6, zone=ZoneType.SHELTERED_NEUTRAL),
            ],
        )


def test_non_accessible_table_cannot_set_max_wheelchairs():
    with pytest.raises(ValidationError, match="not wheelchair_accessible"):
        Table(
            table_id="T1",
            capacity=6,
            zone=ZoneType.SHELTERED_NEUTRAL,
            wheelchair_accessible=False,
            max_wheelchairs=2,
        )


def test_self_incompatibility_rejected():
    with pytest.raises(ValidationError, match="cannot list themselves"):
        Guest(guest_id="G1", name="Ramesh", incompatible_guest_ids=["G1"])


def test_null_booleans_and_blank_ids_rejected():
    with pytest.raises(ValidationError):
        Guest(guest_id="   ", name="Valid Name")
    with pytest.raises(ValidationError):
        Guest(guest_id="G1", name="Valid", elderly=None)  # type: ignore[arg-type]


def test_duplicate_guest_ids_and_invalid_references_rejected(small_venue: Venue):
    g1 = Guest(guest_id="G1", name="A")
    g1_dup = Guest(guest_id="G1", name="B")
    with pytest.raises(ValueError, match="Duplicate guest_id"):
        validate_cross_references(small_venue, [g1, g1_dup])

    g_bad_incompat = Guest(guest_id="G1", name="A", incompatible_guest_ids=["NO_SUCH_GUEST"])
    with pytest.raises(ValueError, match="unknown incompatible_guest_id"):
        validate_cross_references(small_venue, [g_bad_incompat])

    g_bad_pin = Guest(
        guest_id="G1",
        name="A",
        preferences=SeatingPreference(pinned_table_id="T_MISSING"),
    )
    with pytest.raises(ValueError, match="unknown pinned_table_id"):
        validate_cross_references(small_venue, [g_bad_pin])

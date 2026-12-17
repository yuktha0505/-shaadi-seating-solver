"""Shared test fixtures for Shaadi Seating Solver Phase 1 tests."""

import json
from pathlib import Path
from typing import Dict

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models.domain import Guest, SeatingPreference, Table, Venue, ZoneType


SAMPLE_FILE = Path(__file__).resolve().parents[2] / "sample_data" / "winter_sangeet_venue.json"


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture
def sample_payload() -> Dict:
    with SAMPLE_FILE.open("r", encoding="utf-8") as fh:
        return json.load(fh)


@pytest.fixture
def small_venue() -> Venue:
    return Venue(
        venue_id="test-venue-1",
        name="Test Courtyard",
        default_max_wheelchairs_per_accessible_table=1,
        tables=[
            Table(
                table_id="T_WARM",
                label="Heated Stage",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=True,
                draught_exposed=False,
            ),
            Table(
                table_id="T_NEUTRAL",
                label="Center",
                capacity=4,
                zone=ZoneType.SHELTERED_NEUTRAL,
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=False,
                draught_exposed=False,
            ),
            Table(
                table_id="T_COLD",
                label="Tent Flap",
                capacity=4,
                zone=ZoneType.COLD_DRAUGHT,
                wheelchair_accessible=False,
                has_heating_shelter=False,
                draught_exposed=True,
            ),
        ],
    )

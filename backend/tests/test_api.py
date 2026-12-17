"""FastAPI endpoint integration tests verifying actual HTTP payloads and allocations."""

from fastapi.testclient import TestClient


def test_health_endpoint(client: TestClient):
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert "ortools_version" in body


def test_validate_venue_endpoint(client: TestClient, sample_payload):
    resp = client.post(
        "/api/v1/venues/validate",
        json={"venue": sample_payload["venue"], "guests": sample_payload["guests"]},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["valid"] is True
    assert body["metrics"]["total_capacity"] == 56
    assert body["metrics"]["accessible_wheelchair_slots"] == 6


def test_optimize_and_validate_endpoints_end_to_end(client: TestClient, sample_payload):
    opt_resp = client.post("/api/v1/seating/optimize", json=sample_payload)
    assert opt_resp.status_code == 200
    opt_body = opt_resp.json()
    assert opt_body["validation_status"] in ("VALID", "VALID_WITH_SOFT_VIOLATIONS")
    assert opt_body["validation_report"]["is_hard_valid"] is True
    assignments = opt_body["plan"]["assignments"]
    assert len(assignments) == 48

    # Feed optimized assignments back into independent /seating/validate endpoint
    val_resp = client.post(
        "/api/v1/seating/validate",
        json={
            "venue": sample_payload["venue"],
            "guests": sample_payload["guests"],
            "assignments": assignments,
        },
    )
    assert val_resp.status_code == 200
    val_body = val_resp.json()
    assert val_body["validation_report"]["is_hard_valid"] is True
    assert val_body["validation_report"]["hard_violation_count"] == 0


def test_optimize_rejects_invalid_guest_references_with_422(client: TestClient, sample_payload):
    bad_payload = {
        "venue": sample_payload["venue"],
        "guests": [
            {
                "guest_id": "G1",
                "name": "Solo Guest",
                "incompatible_guest_ids": ["DOES_NOT_EXIST"],
            }
        ],
    }
    resp = client.post("/api/v1/seating/optimize", json=bad_payload)
    assert resp.status_code == 422
    assert "unknown incompatible_guest_id" in resp.json()["detail"]


def test_validate_seating_detects_tampered_plan_via_api(client: TestClient, sample_payload):
    # Assign incompatible G03 and G15 to T6 (and G01 wheelchair to T6)
    bad_map = {g["guest_id"]: "T2" for g in sample_payload["guests"]}
    bad_map["G01"] = "T6"
    bad_map["G03"] = "T6"
    bad_map["G15"] = "T6"
    resp = client.post(
        "/api/v1/seating/validate",
        json={
            "venue": sample_payload["venue"],
            "guests": sample_payload["guests"],
            "guest_table_map": bad_map,
        },
    )
    assert resp.status_code == 200
    report = resp.json()["validation_report"]
    assert report["is_hard_valid"] is False
    codes = {v["code"] for v in report["hard_violations"]}
    assert "WHEELCHAIR_AT_INACCESSIBLE_TABLE" in codes
    assert "INCOMPATIBLE_PAIR_TOGETHER" in codes
    assert "TABLE_CAPACITY_EXCEEDED" in codes


def test_sample_event_endpoint_and_import_traversal_guard(client: TestClient):
    resp = client.get("/api/v1/demo/sample-event")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["venue"]["tables"]) >= 6
    assert len(data["guests"]) == 48

    bad_import = client.post(
        "/api/v1/guests/import",
        json={"s3_key": "uploads/guests/../../etc/passwd"},
    )
    assert bad_import.status_code == 422

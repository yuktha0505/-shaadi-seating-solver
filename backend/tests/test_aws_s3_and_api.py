"""Mocked AWS S3 tests for CSV upload/import, plan export, and controlled downloads."""

from __future__ import annotations

import csv
import io
import json
import urllib.parse
from typing import Any, Dict, Optional

import boto3
import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from app.main import app
from app.models.domain import Guest, Table, Venue, ZoneType
from app.storage.base import get_plan_store
from app.storage.s3_service import S3StorageService


class FakeStreamingBody:
    def __init__(self, data: bytes) -> None:
        self._data = data

    def read(self) -> bytes:
        return self._data


class FakeS3Client:
    """In-memory mock of boto3 S3 client validating private uploads, keys, and errors."""

    def __init__(self) -> None:
        self.objects: Dict[str, Dict[str, Any]] = {}
        self.forced_error: Optional[ClientError] = None

    def put_object(self, **kwargs: Any) -> Dict[str, Any]:
        if self.forced_error is not None:
            raise self.forced_error
        assert "ACL" not in kwargs, "Objects must remain private with no public ACL."
        assert kwargs.get("ServerSideEncryption") == "AES256"
        key = kwargs["Key"]
        self.objects[key] = {
            "Body": kwargs["Body"],
            "ContentType": kwargs.get("ContentType"),
        }
        return {"ETag": '"mock-etag"'}

    def get_object(self, **kwargs: Any) -> Dict[str, Any]:
        if self.forced_error is not None:
            raise self.forced_error
        key = kwargs["Key"]
        if key not in self.objects:
            raise ClientError(
                {"Error": {"Code": "NoSuchKey", "Message": "The specified key does not exist."}},
                "GetObject",
            )
        return {"Body": FakeStreamingBody(self.objects[key]["Body"])}

    def generate_presigned_url(self, ClientMethod: str, Params: Dict[str, str], ExpiresIn: int) -> str:
        if self.forced_error is not None:
            raise self.forced_error
        return f"https://mock-s3.ap-south-1.amazonaws.com/{Params['Bucket']}/{Params['Key']}?X-Amz-Expires={ExpiresIn}"


@pytest.fixture(autouse=True)
def clean_store():
    get_plan_store().clear()
    yield
    get_plan_store().clear()


def _sample_csv_bytes() -> bytes:
    return (
        "guest_id,name,elderly,wheelchair_required,family_group_id,incompatible_guest_ids,vip,preferred_zones,prefer_warm_seating\n"
        "G1,Dada Sharma,true,true,FAM1,,true,vip_stage;warm_heated,true\n"
        "G2,Dadi Sharma,true,false,FAM1,,true,warm_heated,true\n"
        "G3,Uncle A,false,false,FAM2,G4,false,,false\n"
        "G4,Uncle B,false,false,FAM3,G3,false,,false\n"
    ).encode("utf-8")


def _sample_venue() -> Venue:
    return Venue(
        venue_id="s3-venue",
        name="S3 Test Hall",
        tables=[
            Table(
                table_id="T1",
                label="Stage Warm",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                wheelchair_accessible=True,
                max_wheelchairs=2,
                has_heating_shelter=True,
            ),
            Table(table_id="T2", label="Neutral", capacity=4, zone=ZoneType.SHELTERED_NEUTRAL),
        ],
    )


def test_s3_csv_upload_import_and_path_traversal_sanitization(monkeypatch):
    fake_s3 = FakeS3Client()
    s3_svc = S3StorageService(bucket_name="test-shaadi-bucket", s3_client=fake_s3)
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: s3_svc)

    client = TestClient(app)
    # Path traversal filename must never become the raw S3 key
    upload_resp = client.post(
        "/api/v1/guests/upload-csv",
        files={"file": ("../../etc/passwd.csv", _sample_csv_bytes(), "text/csv")},
    )
    assert upload_resp.status_code == 200
    up_body = upload_resp.json()
    s3_key = up_body["s3_key"]
    assert s3_key.startswith("uploads/guests/")
    assert ".." not in s3_key
    assert up_body["row_count"] == 4
    assert s3_key in fake_s3.objects

    # Import directly from S3 key and cross-validate with venue
    imp_resp = client.post(
        "/api/v1/guests/import",
        json={"s3_key": s3_key, "venue": _sample_venue().model_dump(mode="json")},
    )
    assert imp_resp.status_code == 200
    imp_body = imp_resp.json()
    assert imp_body["valid"] is True
    assert imp_body["guest_count"] == 4


def test_s3_rejects_invalid_upload_types_and_oversized_files(monkeypatch):
    fake_s3 = FakeS3Client()
    s3_svc = S3StorageService(
        bucket_name="test-shaadi-bucket",
        max_upload_bytes=120,
        s3_client=fake_s3,
    )
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: s3_svc)
    client = TestClient(app)

    # Disallowed extension
    r_ext = client.post(
        "/api/v1/guests/upload-csv",
        files={"file": ("payload.exe", b"guest_id,name\nG1,A\n", "application/octet-stream")},
    )
    assert r_ext.status_code == 400

    # Disallowed MIME type
    r_mime = client.post(
        "/api/v1/guests/upload-csv",
        files={"file": ("guests.csv", b"guest_id,name\nG1,A\n", "application/x-msdownload")},
    )
    assert r_mime.status_code == 400

    # Oversized CSV
    r_big = client.post(
        "/api/v1/guests/upload-csv",
        files={"file": ("guests.csv", _sample_csv_bytes(), "text/csv")},
    )
    assert r_big.status_code == 400

    # Non-UTF8 binary bytes
    r_bin = client.post(
        "/api/v1/guests/upload-csv",
        files={"file": ("guests.csv", b"\xff\xfe\x00\x01", "text/csv")},
    )
    assert r_bin.status_code == 400


def test_s3_plan_export_csv_json_and_controlled_download(monkeypatch):
    fake_s3 = FakeS3Client()
    s3_svc = S3StorageService(bucket_name="test-shaadi-bucket", s3_client=fake_s3)
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: s3_svc)
    client = TestClient(app)

    venue = _sample_venue()
    guests = [
        Guest(guest_id="G1", name="Dada", elderly=True, wheelchair_required=True),
        Guest(guest_id="G2", name="Uncle A", incompatible_guest_ids=["G3"]),
        Guest(guest_id="G3", name="Uncle B"),
    ]
    c_resp = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "export-plan",
            "venue": venue.model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in guests],
        },
    )
    assert c_resp.status_code == 201

    # Export CSV
    exp_csv = client.post(
        "/api/v1/seating/plans/export-plan/export",
        json={"format": "csv", "include_presigned_url": True},
    )
    assert exp_csv.status_code == 200
    csv_meta = exp_csv.json()
    assert csv_meta["s3_key"].startswith("exports/export-plan/v1/")
    assert "mock-s3.ap-south-1.amazonaws.com" in csv_meta["presigned_url"]

    # Stream download & verify actual CSV rows
    dl_csv = client.get(
        "/api/v1/seating/plans/export-plan/exports/download",
        params={"s3_key": csv_meta["s3_key"], "mode": "stream"},
    )
    assert dl_csv.status_code == 200
    assert "attachment;" in dl_csv.headers["content-disposition"]
    rows = list(csv.DictReader(io.StringIO(dl_csv.text)))
    assert len(rows) == 3
    assert {r["guest_id"] for r in rows} == {"G1", "G2", "G3"}
    by_id = {r["guest_id"]: r["table_id"] for r in rows}
    assert by_id["G1"] == "T1"  # wheelchair accessible
    assert by_id["G2"] != by_id["G3"]  # incompatible separated

    # Export JSON and check presigned mode
    exp_json = client.post(
        "/api/v1/seating/plans/export-plan/export",
        json={"format": "json", "include_presigned_url": False},
    )
    assert exp_json.status_code == 200
    json_key = exp_json.json()["s3_key"]
    dl_json = client.get(
        "/api/v1/seating/plans/export-plan/exports/download",
        params={"s3_key": json_key, "mode": "stream"},
    )
    assert dl_json.status_code == 200
    parsed = json.loads(dl_json.text)
    assert parsed["plan_id"] == "export-plan"
    assert parsed["version"] == 1
    assert len(parsed["assignments"]) == 3

    # Missing S3 key -> 404
    r_missing = client.get(
        "/api/v1/seating/plans/export-plan/exports/download",
        params={"s3_key": "exports/export-plan/v1/does_not_exist.csv", "mode": "stream"},
    )
    assert r_missing.status_code == 404

    # Cross-plan key scope violation -> 400
    r_scope = client.get(
        "/api/v1/seating/plans/export-plan/exports/download",
        params={"s3_key": "uploads/guests/secret.csv", "mode": "stream"},
    )
    assert r_scope.status_code == 400


def test_s3_real_boto3_presigned_url_uses_regional_virtual_host_sigv4(monkeypatch):
    """Offline regression test: real boto3 S3 client emits regional virtual-hosted SigV4 presigned URLs."""
    offline_session = boto3.Session(
        aws_access_key_id="AKIAIOSFODNN7EXAMPLE",
        aws_secret_access_key="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region_name="ap-south-1",
    )
    monkeypatch.setattr(
        "app.storage.s3_service.create_boto3_session",
        lambda settings=None: offline_session,
    )

    bucket = "shaadi-seating-data-test"
    key = "exports/plan-1/v1/r2_abc_seating.csv"
    svc = S3StorageService(bucket_name=bucket, presigned_expiry_seconds=300)

    assert svc._client.meta.region_name == "ap-south-1"
    assert svc._client.meta.config.signature_version == "s3v4"
    assert svc._client.meta.config.s3 == {"addressing_style": "virtual"}

    url = svc.generate_presigned_download_url(key)
    parsed = urllib.parse.urlparse(url)
    query = urllib.parse.parse_qs(parsed.query)

    assert parsed.scheme == "https"
    assert parsed.netloc == f"{bucket}.s3.ap-south-1.amazonaws.com"
    assert parsed.netloc != f"{bucket}.s3.amazonaws.com"
    assert parsed.path == f"/{key}"
    assert query["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]
    assert "ap-south-1/s3/aws4_request" in query["X-Amz-Credential"][0]
    assert query["X-Amz-Expires"] == ["300"]

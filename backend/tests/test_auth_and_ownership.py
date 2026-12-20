"""Offline RS256 Cognito JWT verification, fail-closed config, and ownership isolation tests."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from typing import Any, Dict, Optional
import uuid

from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
import jwt
from jwt.algorithms import RSAAlgorithm
import pytest

from app.core.auth import reset_jwks_client_cache
from app.core.config import get_settings
from app.main import app, create_app
from app.models.api_schemas import CreatePlanRequest
from app.models.domain import Guest, RsvpChangeRequest, StoredSeatingPlan, Table, Venue, ZoneType
from app.services.seating_service import (
    AuthenticationRequiredError,
    PlanNotFoundError,
    create_stored_plan,
    get_stored_plan,
    upload_guest_csv_file,
)
from app.storage.base import get_plan_store
from app.storage.dynamodb_store import DynamoDBPlanStore
from app.storage.s3_service import LocalObjectStorageService, S3StorageService
from tests.test_aws_dynamodb import FakeDynamoDBClient
from tests.test_aws_s3_and_api import FakeS3Client


_REGION = "ap-south-1"
_USER_POOL_ID = "ap-south-1_TestPool1"
_CLIENT_ID = "1exampleclientid23456"
_ISSUER = f"https://cognito-idp.{_REGION}.amazonaws.com/{_USER_POOL_ID}"
_KID_PRIMARY = "test-key-1"


def _generate_rsa_keypair() -> tuple[rsa.RSAPrivateKey, Dict[str, Any]]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_jwk = json.loads(RSAAlgorithm.to_jwk(private_key.public_key()))
    public_jwk["kid"] = _KID_PRIMARY
    public_jwk["use"] = "sig"
    public_jwk["alg"] = "RS256"
    return private_key, public_jwk


_PRIMARY_PRIV_KEY, _PRIMARY_JWK = _generate_rsa_keypair()
_UNTRUSTED_PRIV_KEY, _ = _generate_rsa_keypair()


def _sign_token(
    *,
    private_key: Any = _PRIMARY_PRIV_KEY,
    kid: Optional[str] = _KID_PRIMARY,
    alg: str = "RS256",
    sub: Optional[str] = "550e8400-e29b-41d4-a716-446655440001",
    iss: Optional[str] = _ISSUER,
    client_id: Optional[str] = _CLIENT_ID,
    aud: Optional[str] = None,
    token_use: Optional[str] = "access",
    exp_offset_seconds: int = 3600,
) -> str:
    now = datetime.now(timezone.utc)
    payload: Dict[str, Any] = {
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=exp_offset_seconds)).timestamp()),
    }
    if sub is not None:
        payload["sub"] = sub
    if iss is not None:
        payload["iss"] = iss
    if client_id is not None:
        payload["client_id"] = client_id
    if aud is not None:
        payload["aud"] = aud
    if token_use is not None:
        payload["token_use"] = token_use

    headers: Dict[str, Any] = {}
    if kid is not None:
        headers["kid"] = kid

    return jwt.encode(payload, private_key, algorithm=alg, headers=headers)


def _sample_venue() -> Venue:
    return Venue(
        venue_id="auth-test-venue",
        name="Royal Courtyard",
        tables=[
            Table(
                table_id="T1",
                label="Warm Pavilion",
                capacity=4,
                zone=ZoneType.WARM_HEATED,
                wheelchair_accessible=True,
                max_wheelchairs=1,
                has_heating_shelter=True,
            ),
            Table(
                table_id="T2",
                label="Sheltered Hall",
                capacity=4,
                zone=ZoneType.SHELTERED_NEUTRAL,
            ),
        ],
    )


def _sample_guests() -> list[Guest]:
    return [
        Guest(guest_id="G1", name="Dada Ji", elderly=True, wheelchair_required=True),
        Guest(guest_id="G2", name="Dadi Ji", elderly=True),
        Guest(guest_id="G3", name="Aarav"),
        Guest(guest_id="G4", name="Meera"),
    ]


@pytest.fixture
def auth_env(monkeypatch):
    get_plan_store().clear()
    reset_jwks_client_cache()
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("STORAGE_BACKEND", "memory")
    monkeypatch.setenv("AUTH_ENABLED", "true")
    monkeypatch.setenv("COGNITO_REGION", _REGION)
    monkeypatch.setenv("COGNITO_USER_POOL_ID", _USER_POOL_ID)
    monkeypatch.setenv("COGNITO_APP_CLIENT_ID", _CLIENT_ID)
    get_settings.cache_clear()

    # Mock only JWKS HTTP retrieval; PyJWKClient & jwt.decode still execute real RS256 verification.
    monkeypatch.setattr(
        "app.core.auth.PyJWKClient.fetch_data",
        lambda self: {"keys": [_PRIMARY_JWK]},
    )

    yield

    get_plan_store().clear()
    reset_jwks_client_cache()
    monkeypatch.delenv("AUTH_ENABLED", raising=False)
    monkeypatch.delenv("COGNITO_REGION", raising=False)
    monkeypatch.delenv("COGNITO_USER_POOL_ID", raising=False)
    monkeypatch.delenv("COGNITO_APP_CLIENT_ID", raising=False)
    get_settings.cache_clear()


def test_health_public_and_all_other_routes_require_token(auth_env):
    client = TestClient(app)

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    sample_venue_json = _sample_venue().model_dump(mode="json")
    sample_guests_json = [g.model_dump(mode="json") for g in _sample_guests()]

    protected_calls = [
        ("GET", "/api/v1/demo/sample-event", {}),
        ("POST", "/api/v1/venues/validate", {"json": {"venue": sample_venue_json}}),
        (
            "POST",
            "/api/v1/seating/optimize",
            {"json": {"venue": sample_venue_json, "guests": sample_guests_json}},
        ),
        (
            "POST",
            "/api/v1/seating/validate",
            {
                "json": {
                    "venue": sample_venue_json,
                    "guests": sample_guests_json,
                    "guest_table_map": {"G1": "T1", "G2": "T1", "G3": "T2", "G4": "T2"},
                }
            },
        ),
        (
            "POST",
            "/api/v1/seating/plans",
            {"json": {"venue": sample_venue_json, "guests": sample_guests_json}},
        ),
        ("GET", "/api/v1/seating/plans/plan-any", {}),
        (
            "POST",
            "/api/v1/seating/plans/plan-any/rsvp",
            {"json": {"add_guests": [], "cancel_guest_ids": [], "update_guests": []}},
        ),
        ("POST", "/api/v1/seating/plans/plan-any/reoptimize", {"json": {}}),
        (
            "POST",
            "/api/v1/seating/plans/plan-any/cold-wave/propose",
            {"json": {"zone_id": "T1", "operational_state": "HEATER_FAILURE"}},
        ),
        ("GET", "/api/v1/seating/plans/plan-any/cold-wave/proposal", {}),
        (
            "POST",
            "/api/v1/seating/plans/plan-any/cold-wave/approve",
            {"json": {"proposal_id": "cwp-1"}},
        ),
        (
            "POST",
            "/api/v1/seating/plans/plan-any/cold-wave/reject",
            {"json": {"proposal_id": "cwp-1"}},
        ),
        (
            "POST",
            "/api/v1/guests/upload-csv",
            {"files": {"file": ("guests.csv", b"guest_id,name\nG1,A\n", "text/csv")}},
        ),
        ("POST", "/api/v1/guests/import", {"json": {"csv_content": "guest_id,name\nG1,A\n"}}),
        ("POST", "/api/v1/seating/plans/plan-any/export", {"json": {"format": "csv"}}),
        (
            "GET",
            "/api/v1/seating/plans/plan-any/exports/download",
            {"params": {"s3_key": "exports/plan-any/v1/test.csv", "mode": "stream"}},
        ),
    ]

    for method, path, kwargs in protected_calls:
        resp = client.request(method, path, **kwargs)
        assert resp.status_code == 401, f"Expected 401 for {method} {path}, got {resp.status_code}"
        assert resp.headers.get("www-authenticate") == "Bearer"


def test_jwt_validation_rejects_malformed_unsigned_and_bad_claim_tokens(auth_env):
    client = TestClient(app)

    alg_none_token = jwt.encode(
        {
            "sub": "user-a",
            "iss": _ISSUER,
            "client_id": _CLIENT_ID,
            "token_use": "access",
            "exp": int((datetime.now(timezone.utc) + timedelta(minutes=10)).timestamp()),
        },
        key=None,
        algorithm="none",
    )
    hs256_token = jwt.encode(
        {
            "sub": "user-a",
            "iss": _ISSUER,
            "client_id": _CLIENT_ID,
            "token_use": "access",
            "exp": int((datetime.now(timezone.utc) + timedelta(minutes=10)).timestamp()),
        },
        key="shared-secret-value-over-32-bytes!!",
        algorithm="HS256",
        headers={"kid": _KID_PRIMARY},
    )

    bad_tokens = [
        "not-a-jwt",
        "eyJhbGciOiJub25lIn0.e30.",
        alg_none_token,
        hs256_token,
        _sign_token(private_key=_UNTRUSTED_PRIV_KEY),
        _sign_token(kid="unknown-kid"),
        _sign_token(exp_offset_seconds=-120),
        _sign_token(iss="https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_OtherPool"),
        _sign_token(client_id="wrong-client-id"),
        _sign_token(token_use="id", client_id=None, aud=_CLIENT_ID),
        _sign_token(token_use=None),
        _sign_token(sub="   "),
        _sign_token(sub=None),
    ]

    for tok in bad_tokens:
        resp = client.get(
            "/api/v1/demo/sample-event",
            headers={"Authorization": f"Bearer {tok}"},
        )
        assert resp.status_code == 401
        assert resp.headers.get("www-authenticate") == "Bearer"

    non_bearer = client.get(
        "/api/v1/demo/sample-event",
        headers={"Authorization": "Basic dXNlcjpwYXNz"},
    )
    assert non_bearer.status_code == 401
    assert non_bearer.headers.get("www-authenticate") == "Bearer"


def test_user_a_lifecycle_and_cross_user_isolation(auth_env, monkeypatch):
    fake_s3 = FakeS3Client()
    s3_svc = S3StorageService(bucket_name="test-auth-bucket", s3_client=fake_s3)
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: s3_svc)

    user_a_sub = "11111111-1111-1111-1111-111111111111"
    user_b_sub = "22222222-2222-2222-2222-222222222222"
    token_a = _sign_token(sub=user_a_sub)
    token_b = _sign_token(sub=user_b_sub)
    headers_a = {"Authorization": f"Bearer {token_a}"}
    headers_b = {"Authorization": f"Bearer {token_b}"}

    client = TestClient(app)

    # User A creates plan (authenticated mode generates full UUID server-side)
    create_resp = client.post(
        "/api/v1/seating/plans",
        headers=headers_a,
        json={
            "venue": _sample_venue().model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in _sample_guests()],
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    assert created["owner_id"] == user_a_sub
    plan_id = created["plan_id"]
    assert plan_id.startswith("plan-")
    assert len(plan_id) == len("plan-") + 32
    assert uuid.UUID(plan_id[len("plan-"):]).hex == plan_id[len("plan-"):]
    zone_id = created["venue"]["zones"][0]["zone_id"]

    # User A can read, stage RSVP, reoptimize, propose/reject/propose/approve Cold Wave, export, and download
    assert client.get(f"/api/v1/seating/plans/{plan_id}", headers=headers_a).status_code == 200

    stage_resp = client.post(
        f"/api/v1/seating/plans/{plan_id}/rsvp",
        headers=headers_a,
        json={"add_guests": [{"guest_id": "G5", "name": "Rohan"}], "cancel_guest_ids": [], "update_guests": []},
    )
    assert stage_resp.status_code == 200

    reopt_resp = client.post(
        f"/api/v1/seating/plans/{plan_id}/reoptimize",
        headers=headers_a,
        json={},
    )
    assert reopt_resp.status_code == 200
    assert reopt_resp.json()["plan"]["owner_id"] == user_a_sub

    propose_resp = client.post(
        f"/api/v1/seating/plans/{plan_id}/cold-wave/propose",
        headers=headers_a,
        json={"zone_id": zone_id, "operational_state": "HEATER_FAILURE"},
    )
    assert propose_resp.status_code == 200
    assert propose_resp.json()["proposal_created"] is True
    proposal_id = propose_resp.json()["proposal"]["proposal_id"]

    assert client.get(f"/api/v1/seating/plans/{plan_id}/cold-wave/proposal", headers=headers_a).status_code == 200

    # User B receives identical 404 for foreign plan AND nonexistent plan across every plan operation
    nonexistent_id = "plan-definitely-missing"
    foreign_vs_missing = [
        ("GET", f"/api/v1/seating/plans/{{pid}}", {}),
        (
            "POST",
            f"/api/v1/seating/plans/{{pid}}/rsvp",
            {"json": {"add_guests": [], "cancel_guest_ids": ["G1"], "update_guests": []}},
        ),
        ("POST", f"/api/v1/seating/plans/{{pid}}/reoptimize", {"json": {}}),
        (
            "POST",
            f"/api/v1/seating/plans/{{pid}}/cold-wave/propose",
            {"json": {"zone_id": zone_id, "operational_state": "HEATER_FAILURE"}},
        ),
        ("GET", f"/api/v1/seating/plans/{{pid}}/cold-wave/proposal", {}),
        (
            "POST",
            f"/api/v1/seating/plans/{{pid}}/cold-wave/approve",
            {"json": {"proposal_id": proposal_id}},
        ),
        (
            "POST",
            f"/api/v1/seating/plans/{{pid}}/cold-wave/reject",
            {"json": {"proposal_id": proposal_id}},
        ),
        ("POST", f"/api/v1/seating/plans/{{pid}}/export", {"json": {"format": "csv"}}),
        (
            "GET",
            f"/api/v1/seating/plans/{{pid}}/exports/download",
            {"params": {"s3_key": f"exports/{plan_id}/v1/any.csv", "mode": "stream"}},
        ),
        (
            "GET",
            f"/api/v1/seating/plans/{{pid}}/exports/download",
            {"params": {"s3_key": f"exports/{plan_id}/v1/any.csv", "mode": "presigned"}},
        ),
    ]

    for method, tmpl, kwargs in foreign_vs_missing:
        r_foreign = client.request(method, tmpl.format(pid=plan_id), headers=headers_b, **kwargs)
        r_missing = client.request(method, tmpl.format(pid=nonexistent_id), headers=headers_b, **kwargs)
        assert r_foreign.status_code == 404, f"{method} {tmpl} returned {r_foreign.status_code}"
        assert r_missing.status_code == 404
        assert r_foreign.json() == {"detail": f"Plan '{plan_id}' not found."}
        assert r_missing.json() == {"detail": f"Plan '{nonexistent_id}' not found."}

    # User A rejects, then re-proposes and approves cleanly while preserving owner_id
    reject_resp = client.post(
        f"/api/v1/seating/plans/{plan_id}/cold-wave/reject",
        headers=headers_a,
        json={"proposal_id": proposal_id},
    )
    assert reject_resp.status_code == 200
    assert reject_resp.json()["owner_id"] == user_a_sub

    propose_2 = client.post(
        f"/api/v1/seating/plans/{plan_id}/cold-wave/propose",
        headers=headers_a,
        json={"zone_id": zone_id, "operational_state": "HEATER_FAILURE"},
    )
    assert propose_2.status_code == 200
    proposal_2_id = propose_2.json()["proposal"]["proposal_id"]

    approve_resp = client.post(
        f"/api/v1/seating/plans/{plan_id}/cold-wave/approve",
        headers=headers_a,
        json={"proposal_id": proposal_2_id},
    )
    assert approve_resp.status_code == 200
    assert approve_resp.json()["owner_id"] == user_a_sub

    exp_resp = client.post(
        f"/api/v1/seating/plans/{plan_id}/export",
        headers=headers_a,
        json={"format": "csv", "include_presigned_url": True},
    )
    assert exp_resp.status_code == 200
    export_key = exp_resp.json()["s3_key"]
    assert export_key.startswith(f"exports/{user_a_sub}/{plan_id}/")

    assert (
        client.get(
            f"/api/v1/seating/plans/{plan_id}/exports/download",
            headers=headers_a,
            params={"s3_key": export_key, "mode": "stream"},
        ).status_code
        == 200
    )
    # User B cannot download User A's export either
    assert (
        client.get(
            f"/api/v1/seating/plans/{plan_id}/exports/download",
            headers=headers_b,
            params={"s3_key": export_key, "mode": "stream"},
        ).status_code
        == 404
    )


def test_s3_csv_upload_prefix_isolation_and_traversal_guards(auth_env, monkeypatch):
    fake_s3 = FakeS3Client()
    s3_svc = S3StorageService(bucket_name="test-auth-bucket", s3_client=fake_s3)
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: s3_svc)

    user_a_sub = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    user_b_sub = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
    headers_a = {"Authorization": f"Bearer {_sign_token(sub=user_a_sub)}"}
    headers_b = {"Authorization": f"Bearer {_sign_token(sub=user_b_sub)}"}

    client = TestClient(app)
    csv_bytes = b"guest_id,name,elderly\nG1,Guest One,true\n"
    up_resp = client.post(
        "/api/v1/guests/upload-csv",
        headers=headers_a,
        files={"file": ("family_list.csv", csv_bytes, "text/csv")},
    )
    assert up_resp.status_code == 200
    s3_key = up_resp.json()["s3_key"]
    assert s3_key.startswith(f"uploads/guests/{user_a_sub}/")
    assert s3_key.endswith("_family_list.csv")

    # Owner imports successfully
    ok_import = client.post(
        "/api/v1/guests/import",
        headers=headers_a,
        json={"s3_key": s3_key},
    )
    assert ok_import.status_code == 200
    assert ok_import.json()["guest_count"] == 1

    # User B cannot import User A's CSV key
    cross_import = client.post(
        "/api/v1/guests/import",
        headers=headers_b,
        json={"s3_key": s3_key},
    )
    assert cross_import.status_code == 403

    # Seed legacy unscoped object directly in FakeS3Client; authenticated user must not read it
    legacy_key = "uploads/guests/legacy_secret.csv"
    fake_s3.objects[legacy_key] = {"Body": csv_bytes, "ContentType": "text/csv"}
    legacy_import = client.post(
        "/api/v1/guests/import",
        headers=headers_b,
        json={"s3_key": legacy_key},
    )
    assert legacy_import.status_code == 403

    # Traversal and malformed keys rejected with 422
    for bad_key in [
        f"uploads/guests/{user_b_sub}/../../etc/passwd.csv",
        f"uploads/guests/{user_b_sub}/nested/extra.csv",
        "exports/plan-1/v1/data.csv",
        f"uploads/guests/{user_b_sub}\\evil.csv",
    ]:
        bad_resp = client.post(
            "/api/v1/guests/import",
            headers=headers_b,
            json={"s3_key": bad_key},
        )
        assert bad_resp.status_code == 422


def test_legacy_unowned_plan_cannot_be_claimed_or_accessed(auth_env):
    # Insert legacy plan directly into store with owner_id=None
    store = get_plan_store()
    legacy_plan = StoredSeatingPlan.model_validate(
        create_stored_plan.__globals__["build_seating_plan_from_map"]
        if False
        else {
            **create_stored_plan_unauthenticated_fixture(),
            "owner_id": None,
        }
    )
    # Remove owner_id key completely to verify legacy payload backward-compatible deserialization
    raw_legacy = legacy_plan.model_dump(mode="json")
    raw_legacy.pop("owner_id", None)
    deserialized = StoredSeatingPlan.model_validate_json(json.dumps(raw_legacy))
    assert deserialized.owner_id is None
    store.save_plan(deserialized)

    user_a = "user-a-sub"
    token_a = _sign_token(sub=user_a)
    client = TestClient(app)

    r_get = client.get(
        f"/api/v1/seating/plans/{deserialized.plan_id}",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    r_rsvp = client.post(
        f"/api/v1/seating/plans/{deserialized.plan_id}/rsvp",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"add_guests": [], "cancel_guest_ids": [], "update_guests": []},
    )
    assert r_get.status_code == 404
    assert r_rsvp.status_code == 404
    assert store.get_plan(deserialized.plan_id).owner_id is None


def create_stored_plan_unauthenticated_fixture() -> Dict[str, Any]:
    """Build a valid StoredSeatingPlan dict representing pre-auth legacy data."""
    store = DynamoDBPlanStore(table_name="legacy-check", dynamodb_client=FakeDynamoDBClient())
    # Temporarily create without auth using domain objects
    from app.services.validator import build_seating_plan_from_map, validate_seating_plan

    venue = _sample_venue()
    guests = _sample_guests()
    gmap = {g.guest_id: g for g in guests}
    tmap = {t.table_id: t for t in venue.tables}
    amap = {"G1": "T1", "G2": "T1", "G3": "T2", "G4": "T2"}
    plan = build_seating_plan_from_map(venue, gmap, tmap, amap)
    report = validate_seating_plan(venue, guests, amap)
    stored = StoredSeatingPlan(
        plan_id="legacy-plan-1",
        version=1,
        revision=1,
        venue=venue,
        active_guests=guests,
        assignments=plan.assignments,
        table_summaries=plan.table_summaries,
        validation_report=report,
    )
    assert store is not None
    return stored.model_dump(mode="json")


def test_dynamodb_persists_owner_id_in_plan_json_and_top_level_attribute():
    fake_ddb = FakeDynamoDBClient()
    store = DynamoDBPlanStore(table_name="shaadi-seating-plans-test", dynamodb_client=fake_ddb)

    owner_sub = "ddb-owner-uuid-9999"
    plan = create_stored_plan(
        CreatePlanRequest(
            plan_id="ddb-owned-1",
            venue=_sample_venue(),
            guests=_sample_guests(),
        ),
        store=store,
        owner_id=owner_sub,
    )
    assert plan.owner_id == owner_sub

    raw_item = fake_ddb.items["ddb-owned-1"]
    assert raw_item["owner_id"] == {"S": owner_sub}
    assert json.loads(raw_item["plan_json"]["S"])["owner_id"] == owner_sub

    loaded = store.get_plan("ddb-owned-1")
    assert loaded is not None
    assert loaded.owner_id == owner_sub


def test_service_layer_blocks_unauthenticated_calls_when_auth_active(auth_env):
    with pytest.raises(AuthenticationRequiredError):
        create_stored_plan(
            CreatePlanRequest(venue=_sample_venue(), guests=_sample_guests()),
            owner_id=None,
        )
    with pytest.raises(AuthenticationRequiredError):
        get_stored_plan("plan-any", actor_sub=None)
    with pytest.raises(AuthenticationRequiredError):
        upload_guest_csv_file("g.csv", "text/csv", b"guest_id,name\nG1,A\n", owner_sub=None)


def test_development_memory_mode_preserves_unauthenticated_demo(monkeypatch):
    get_plan_store().clear()
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("STORAGE_BACKEND", "memory")
    monkeypatch.delenv("AUTH_ENABLED", raising=False)
    get_settings.cache_clear()

    dev_app = create_app()
    client = TestClient(dev_app)

    create_resp = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "dev-demo-plan",
            "venue": _sample_venue().model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in _sample_guests()],
        },
    )
    assert create_resp.status_code == 201
    assert create_resp.json()["owner_id"] is None

    get_resp = client.get("/api/v1/seating/plans/dev-demo-plan")
    assert get_resp.status_code == 200

    # Ensure unauthenticated local mode also preserves legacy plan deserialization and duplicate 409
    dup_resp = client.post(
        "/api/v1/seating/plans",
        json={
            "plan_id": "dev-demo-plan",
            "venue": _sample_venue().model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in _sample_guests()],
        },
    )
    assert dup_resp.status_code == 409

    loaded = get_stored_plan("dev-demo-plan")
    assert loaded.owner_id is None
    assert isinstance(PlanNotFoundError("x"), LookupError)
    get_plan_store().clear()
    get_settings.cache_clear()


class _SpyS3Client(FakeS3Client):
    """FakeS3Client recording every get_object and generate_presigned_url call."""

    def __init__(self) -> None:
        super().__init__()
        self.get_calls: list[str] = []
        self.presign_calls: list[str] = []

    def get_object(self, **kwargs: Any) -> Dict[str, Any]:
        self.get_calls.append(kwargs["Key"])
        return super().get_object(**kwargs)

    def generate_presigned_url(self, ClientMethod: str, Params: Dict[str, str], ExpiresIn: int) -> str:
        self.presign_calls.append(Params["Key"])
        return super().generate_presigned_url(ClientMethod, Params, ExpiresIn)


def test_export_owner_prefix_isolation_legacy_key_rejection_and_local_store(auth_env, monkeypatch):
    spy_s3 = _SpyS3Client()
    s3_svc = S3StorageService(bucket_name="test-auth-bucket", s3_client=spy_s3)
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: s3_svc)

    user_a_sub = "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa"
    user_b_sub = "bbbbbbbb-2222-2222-2222-bbbbbbbbbbbb"
    headers_a = {"Authorization": f"Bearer {_sign_token(sub=user_a_sub)}"}
    headers_b = {"Authorization": f"Bearer {_sign_token(sub=user_b_sub)}"}

    client = TestClient(app)

    plan_a = client.post(
        "/api/v1/seating/plans",
        headers=headers_a,
        json={
            "venue": _sample_venue().model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in _sample_guests()],
        },
    ).json()["plan_id"]
    plan_b = client.post(
        "/api/v1/seating/plans",
        headers=headers_b,
        json={
            "venue": _sample_venue().model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in _sample_guests()],
        },
    ).json()["plan_id"]

    exp_csv = client.post(
        f"/api/v1/seating/plans/{plan_a}/export",
        headers=headers_a,
        json={"format": "csv", "include_presigned_url": True},
    )
    exp_json = client.post(
        f"/api/v1/seating/plans/{plan_a}/export",
        headers=headers_a,
        json={"format": "json", "include_presigned_url": True},
    )
    assert exp_csv.status_code == 200
    assert exp_json.status_code == 200
    csv_key = exp_csv.json()["s3_key"]
    json_key = exp_json.json()["s3_key"]
    assert csv_key.startswith(f"exports/{user_a_sub}/{plan_a}/v1/")
    assert json_key.startswith(f"exports/{user_a_sub}/{plan_a}/v1/")

    # Same-owner stream and presigned downloads succeed
    assert (
        client.get(
            f"/api/v1/seating/plans/{plan_a}/exports/download",
            headers=headers_a,
            params={"s3_key": csv_key, "mode": "stream"},
        ).status_code
        == 200
    )
    assert (
        client.get(
            f"/api/v1/seating/plans/{plan_a}/exports/download",
            headers=headers_a,
            params={"s3_key": json_key, "mode": "presigned"},
        ).status_code
        == 200
    )

    # Seed legacy unscoped key directly in S3
    legacy_key = f"exports/{plan_a}/v1/r1_legacy_seating.csv"
    spy_s3.objects[legacy_key] = {"Body": b"legacy,secret\n", "ContentType": "text/csv"}

    # Reset spy counters and verify User B and legacy-key requests fail BEFORE any S3 call
    spy_s3.get_calls.clear()
    spy_s3.presign_calls.clear()

    for target_key in (csv_key, json_key):
        # User B using User B's own plan ID with User A's export key -> 400
        assert (
            client.get(
                f"/api/v1/seating/plans/{plan_b}/exports/download",
                headers=headers_b,
                params={"s3_key": target_key, "mode": "stream"},
            ).status_code
            == 400
        )
        assert (
            client.get(
                f"/api/v1/seating/plans/{plan_b}/exports/download",
                headers=headers_b,
                params={"s3_key": target_key, "mode": "presigned"},
            ).status_code
            == 400
        )
        # User B targeting User A's plan ID -> 404
        assert (
            client.get(
                f"/api/v1/seating/plans/{plan_a}/exports/download",
                headers=headers_b,
                params={"s3_key": target_key, "mode": "stream"},
            ).status_code
            == 404
        )
        assert (
            client.get(
                f"/api/v1/seating/plans/{plan_a}/exports/download",
                headers=headers_b,
                params={"s3_key": target_key, "mode": "presigned"},
            ).status_code
            == 404
        )

    # Authenticated User A cannot read legacy unscoped export keys either
    assert (
        client.get(
            f"/api/v1/seating/plans/{plan_a}/exports/download",
            headers=headers_a,
            params={"s3_key": legacy_key, "mode": "stream"},
        ).status_code
        == 400
    )
    assert (
        client.get(
            f"/api/v1/seating/plans/{plan_a}/exports/download",
            headers=headers_a,
            params={"s3_key": legacy_key, "mode": "presigned"},
        ).status_code
        == 400
    )
    assert spy_s3.get_calls == []
    assert spy_s3.presign_calls == []

    # Verify LocalObjectStorageService download URLs work end-to-end with owner-scoped keys
    local_svc = LocalObjectStorageService()
    monkeypatch.setattr("app.services.seating_service.get_s3_service", lambda: local_svc)
    local_exp = client.post(
        f"/api/v1/seating/plans/{plan_a}/export",
        headers=headers_a,
        json={"format": "csv", "include_presigned_url": True},
    )
    assert local_exp.status_code == 200
    local_url = local_exp.json()["presigned_url"]
    assert local_url.startswith(f"/api/v1/seating/plans/{plan_a}/exports/download?")
    assert client.get(local_url, headers=headers_a).status_code == 200
    assert client.get(local_url, headers=headers_b).status_code == 404


def test_export_plan_segment_collision_resistance():
    svc = LocalObjectStorageService()
    owner_a = "11111111-aaaa-bbbb-cccc-111111111111"
    owner_b = "22222222-aaaa-bbbb-cccc-222222222222"

    # IDs differing only after a dot must remain distinct
    seg_dot_1 = svc.sanitize_plan_segment("plan-alpha.v1")
    seg_dot_2 = svc.sanitize_plan_segment("plan-alpha.v2")
    assert seg_dot_1 != seg_dot_2
    assert "v1" in seg_dot_1 and "v2" in seg_dot_2

    # IDs sharing the first 32 characters (both <=64 and >64) must remain distinct
    seg_32_a = svc.sanitize_plan_segment("a" * 32 + "-wedding-one")
    seg_32_b = svc.sanitize_plan_segment("a" * 32 + "-wedding-two")
    assert seg_32_a != seg_32_b

    seg_long_a = svc.sanitize_plan_segment("b" * 70 + "-one")
    seg_long_b = svc.sanitize_plan_segment("b" * 70 + "-two")
    assert seg_long_a != seg_long_b

    # Different IDs normalizing to the exact same readable prefix must stay distinct
    seg_norm_dot = svc.sanitize_plan_segment("plan.a")
    seg_norm_slash = svc.sanitize_plan_segment("plan/a")
    assert seg_norm_dot.startswith("plan_a_") and seg_norm_slash.startswith("plan_a_")
    assert seg_norm_dot != seg_norm_slash

    seg_norm_at = svc.sanitize_plan_segment("plan@1")
    seg_norm_hash = svc.sanitize_plan_segment("plan#1")
    assert seg_norm_at.startswith("plan_1_") and seg_norm_hash.startswith("plan_1_")
    assert seg_norm_at != seg_norm_hash

    # Owner prefixes isolate identical plan IDs across tenants
    key_a = svc.build_export_key("shared-id.v1", version=1, ext="csv", revision=1, owner_sub=owner_a)
    key_b = svc.build_export_key("shared-id.v1", version=1, ext="csv", revision=1, owner_sub=owner_b)
    expected_shared_seg = svc.sanitize_plan_segment("shared-id.v1")
    assert key_a.startswith(f"exports/{owner_a}/{expected_shared_seg}/")
    assert key_b.startswith(f"exports/{owner_b}/{expected_shared_seg}/")
    assert key_a.split("/")[2] == key_b.split("/")[2]
    assert key_a.split("/")[1] != key_b.split("/")[1]


def test_authenticated_plan_id_enumeration_blocked_and_server_uuid_generated(auth_env, monkeypatch):
    user_a_sub = "11111111-1111-1111-1111-111111111111"
    user_b_sub = "22222222-2222-2222-2222-222222222222"
    headers_a = {"Authorization": f"Bearer {_sign_token(sub=user_a_sub)}"}
    headers_b = {"Authorization": f"Bearer {_sign_token(sub=user_b_sub)}"}

    client = TestClient(app)
    created_a = client.post(
        "/api/v1/seating/plans",
        headers=headers_a,
        json={
            "venue": _sample_venue().model_dump(mode="json"),
            "guests": [g.model_dump(mode="json") for g in _sample_guests()],
        },
    )
    assert created_a.status_code == 201
    existing_plan_id = created_a.json()["plan_id"]
    assert existing_plan_id.startswith("plan-")
    assert len(existing_plan_id) == len("plan-") + 32
    assert uuid.UUID(existing_plan_id[len("plan-"):]).hex == existing_plan_id[len("plan-"):]

    store = get_plan_store()
    get_calls: list[str] = []
    solve_calls: list[int] = []
    orig_get_plan = store.get_plan

    def spy_get_plan(pid: str):
        get_calls.append(pid)
        return orig_get_plan(pid)

    monkeypatch.setattr(store, "get_plan", spy_get_plan)
    monkeypatch.setattr(
        "app.services.seating_service.optimize_seating_plan",
        lambda req: solve_calls.append(1),
    )

    payload_base = {
        "venue": _sample_venue().model_dump(mode="json"),
        "guests": [g.model_dump(mode="json") for g in _sample_guests()],
    }

    r_existing = client.post(
        "/api/v1/seating/plans",
        headers=headers_b,
        json={**payload_base, "plan_id": existing_plan_id},
    )
    r_missing = client.post(
        "/api/v1/seating/plans",
        headers=headers_b,
        json={**payload_base, "plan_id": "plan-definitely-nonexistent"},
    )
    r_blank = client.post(
        "/api/v1/seating/plans",
        headers=headers_b,
        json={**payload_base, "plan_id": ""},
    )

    assert r_existing.status_code == 422
    assert r_missing.status_code == 422
    assert r_blank.status_code == 422
    assert r_existing.json() == r_missing.json() == r_blank.json()
    assert get_calls == []
    assert solve_calls == []


@pytest.mark.parametrize(
    ("app_env", "storage_backend", "auth_enabled", "with_cognito"),
    [
        ("production", "memory", "false", True),
        ("production", "memory", None, False),
        ("production", "dynamodb", "false", True),
        ("production", "dynamodb", None, False),
        ("development", "dynamodb", "false", True),
        ("development", "dynamodb", None, False),
        ("staging", "memory", "false", True),
    ],
)
def test_non_dev_and_dynamodb_modes_fail_closed_without_auth_config(
    monkeypatch,
    app_env: str,
    storage_backend: str,
    auth_enabled: Optional[str],
    with_cognito: bool,
):
    monkeypatch.setenv("APP_ENV", app_env)
    monkeypatch.setenv("STORAGE_BACKEND", storage_backend)
    if auth_enabled is None:
        monkeypatch.delenv("AUTH_ENABLED", raising=False)
    else:
        monkeypatch.setenv("AUTH_ENABLED", auth_enabled)

    if with_cognito:
        monkeypatch.setenv("COGNITO_REGION", _REGION)
        monkeypatch.setenv("COGNITO_USER_POOL_ID", _USER_POOL_ID)
        monkeypatch.setenv("COGNITO_APP_CLIENT_ID", _CLIENT_ID)
    else:
        monkeypatch.delenv("COGNITO_USER_POOL_ID", raising=False)
        monkeypatch.delenv("COGNITO_APP_CLIENT_ID", raising=False)

    get_settings.cache_clear()
    with pytest.raises(RuntimeError):
        create_app()

    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("STORAGE_BACKEND", "memory")
    monkeypatch.delenv("AUTH_ENABLED", raising=False)
    monkeypatch.delenv("COGNITO_USER_POOL_ID", raising=False)
    monkeypatch.delenv("COGNITO_APP_CLIENT_ID", raising=False)
    get_settings.cache_clear()

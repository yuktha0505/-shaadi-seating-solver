"""Amazon Cognito RS256 JWT verification and FastAPI authentication dependencies."""

from __future__ import annotations

from dataclasses import dataclass
import hmac
import threading
from typing import Dict, Optional, Tuple

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt
from jwt import PyJWKClient
from jwt.exceptions import PyJWKClientError, PyJWTError

from app.core.config import Settings, get_settings

_BEARER_SCHEME = HTTPBearer(auto_error=False)
_JWKS_CACHE_LOCK = threading.Lock()
_JWKS_CLIENTS: Dict[Tuple[str, int], PyJWKClient] = {}
_LEEWAY_SECONDS = 30


@dataclass(frozen=True)
class AuthenticatedUser:
    """Verified Cognito caller identity extracted from a validated access token."""

    sub: str
    client_id: str
    token_use: str
    username: Optional[str] = None
    scope: Optional[str] = None


def build_cognito_issuer(region: str, user_pool_id: str) -> str:
    """Return the canonical Amazon Cognito issuer URI for a User Pool."""
    return f"https://cognito-idp.{region.strip()}.amazonaws.com/{user_pool_id.strip()}"


def build_cognito_jwks_url(region: str, user_pool_id: str) -> str:
    """Return the canonical JWKS endpoint for a Cognito User Pool."""
    return f"{build_cognito_issuer(region, user_pool_id)}/.well-known/jwks.json"


def get_jwk_client(jwks_url: str, cache_ttl_seconds: int) -> PyJWKClient:
    """Return a cached thread-safe PyJWKClient for Cognito public signing keys."""
    cache_key = (jwks_url, cache_ttl_seconds)
    with _JWKS_CACHE_LOCK:
        client = _JWKS_CLIENTS.get(cache_key)
        if client is None:
            client = PyJWKClient(
                jwks_url,
                cache_keys=True,
                lifespan=cache_ttl_seconds,
                timeout=5,
            )
            _JWKS_CLIENTS[cache_key] = client
        return client


def reset_jwks_client_cache() -> None:
    """Clear cached JWKS clients (for test isolation or pool reconfiguration)."""
    with _JWKS_CACHE_LOCK:
        _JWKS_CLIENTS.clear()


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def verify_cognito_access_token(
    token: str,
    settings: Optional[Settings] = None,
) -> AuthenticatedUser:
    """
    Verify an Amazon Cognito access JWT cryptographically using cached RS256 JWKS.
    Validates RS256 header algorithm, kid, signature, exp, iss, token_use='access',
    client_id, and non-empty sub.
    """
    cfg = settings or get_settings()
    cfg.validate_auth_configuration()

    cleaned_token = (token or "").strip()
    if not cleaned_token or any(ch.isspace() for ch in cleaned_token):
        raise _unauthorized("Invalid bearer token format.")

    try:
        header = jwt.get_unverified_header(cleaned_token)
    except PyJWTError as exc:
        raise _unauthorized("Malformed authentication token.") from exc

    alg = header.get("alg")
    kid = header.get("kid")
    if alg != "RS256" or not isinstance(kid, str) or not kid.strip():
        raise _unauthorized("Unsupported token algorithm or missing key ID.")

    region = cfg.effective_cognito_region
    user_pool_id = (cfg.cognito_user_pool_id or "").strip()
    expected_client_id = (cfg.cognito_app_client_id or "").strip()
    expected_issuer = build_cognito_issuer(region, user_pool_id)
    jwks_url = build_cognito_jwks_url(region, user_pool_id)

    try:
        jwk_client = get_jwk_client(jwks_url, cfg.cognito_jwks_cache_ttl_seconds)
        signing_key = jwk_client.get_signing_key_from_jwt(cleaned_token)
        claims = jwt.decode(
            cleaned_token,
            signing_key.key,
            algorithms=["RS256"],
            issuer=expected_issuer,
            leeway=_LEEWAY_SECONDS,
            options={
                "require": ["exp", "iss", "sub", "token_use"],
                "verify_signature": True,
                "verify_exp": True,
                "verify_iss": True,
                "verify_aud": False,
            },
        )
    except (PyJWKClientError, PyJWTError) as exc:
        raise _unauthorized("Invalid or expired authentication token.") from exc

    if claims.get("token_use") != "access":
        raise _unauthorized("Token must be a Cognito access token.")

    token_client_id = claims.get("client_id")
    if not isinstance(token_client_id, str) or not hmac.compare_digest(
        token_client_id,
        expected_client_id,
    ):
        raise _unauthorized("Token client_id is not authorized for this API.")

    sub = claims.get("sub")
    if not isinstance(sub, str) or not sub.strip():
        raise _unauthorized("Token subject (sub) is missing.")

    username = claims.get("username") or claims.get("cognito:username")
    scope = claims.get("scope")
    return AuthenticatedUser(
        sub=sub.strip(),
        client_id=token_client_id,
        token_use="access",
        username=username if isinstance(username, str) else None,
        scope=scope if isinstance(scope, str) else None,
    )


def require_authenticated_actor(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_BEARER_SCHEME),
) -> Optional[AuthenticatedUser]:
    """
    FastAPI dependency enforcing bearer JWT authentication whenever auth is active.
    Returns None strictly in unauthenticated local development memory mode.
    """
    settings = get_settings()
    settings.validate_auth_configuration()
    if not settings.is_auth_active:
        return None

    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise _unauthorized("Missing bearer authentication token.")

    return verify_cognito_access_token(credentials.credentials, settings=settings)

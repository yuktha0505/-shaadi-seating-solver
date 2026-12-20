"""
Amazon S3 service for private guest CSV uploads and seating-plan exports.

Enforces strict file type/size validation, path-traversal-safe UUID keys,
server-side encryption, private-by-default objects, and presigned download URLs.
"""

from __future__ import annotations

import hashlib
import logging
import re
from pathlib import Path
from typing import Any, Optional
import urllib.parse
from uuid import uuid4

from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.core.config import get_settings
from app.storage.aws_client import create_boto3_session
from app.storage.base import StorageServiceError

logger = logging.getLogger(__name__)

_ALLOWED_CSV_CONTENT_TYPES = {
    "",
    "text/csv",
    "application/csv",
    "application/vnd.ms-excel",
    "text/plain",
    "application/octet-stream",
}
_SAFE_SEGMENT_RE = re.compile(r"[^a-zA-Z0-9_-]+")
_EXACT_SAFE_PLAN_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
_OWNER_SEGMENT_RE = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")


class InvalidUploadError(ValueError):
    """Raised when an uploaded file fails extension, MIME, size, or encoding checks."""


class S3ObjectNotFoundError(LookupError):
    """Raised when a requested S3 object does not exist."""


class S3StorageService:
    """Private S3 object management for CSV uploads and plan exports."""

    def __init__(
        self,
        bucket_name: Optional[str] = None,
        presigned_expiry_seconds: Optional[int] = None,
        max_upload_bytes: Optional[int] = None,
        s3_client: Optional[Any] = None,
    ) -> None:
        settings = get_settings()
        self.bucket_name = bucket_name or settings.aws_s3_bucket
        self.presigned_expiry_seconds = (
            presigned_expiry_seconds or settings.s3_presigned_url_expiry_seconds
        )
        self.max_upload_bytes = max_upload_bytes or settings.max_csv_upload_bytes
        if s3_client is not None:
            self._client = s3_client
        else:
            session = create_boto3_session(settings)
            self._client = session.client(
                "s3",
                config=Config(
                    signature_version="s3v4",
                    s3={"addressing_style": "virtual"},
                ),
            )

    @staticmethod
    def sanitize_segment(raw: str, fallback: str = "file") -> str:
        """Strip path components and unsafe characters so user input never controls S3 paths."""
        basename = Path(raw).name
        stem = Path(basename).stem
        cleaned = _SAFE_SEGMENT_RE.sub("_", stem).strip("_")
        return (cleaned[:32] if cleaned else fallback)

    @staticmethod
    def sanitize_plan_segment(plan_id: str) -> str:
        """
        Encode plan_id into a deterministic, path-safe, collision-resistant S3 segment.
        Clean [a-zA-Z0-9_-] IDs up to 64 chars are preserved verbatim; any ID with dots,
        slashes, special characters, or >64 chars appends a deterministic SHA-256 suffix.
        """
        raw = (plan_id or "").strip()
        if not raw:
            raise ValueError("plan_id must not be empty.")
        if _EXACT_SAFE_PLAN_RE.match(raw):
            return raw
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
        cleaned = _SAFE_SEGMENT_RE.sub("_", raw).strip("_")[:32] or "plan"
        return f"{cleaned}_{digest}"

    @staticmethod
    def sanitize_owner_sub(owner_sub: str) -> str:
        """Validate an owner Cognito subject string for safe S3 prefix scoping without truncation."""
        cleaned = (owner_sub or "").strip()
        if not cleaned or ".." in cleaned or "/" in cleaned or "\\" in cleaned:
            raise ValueError("Invalid owner subject identifier.")
        if not _OWNER_SEGMENT_RE.match(cleaned):
            raise ValueError("Owner subject identifier contains disallowed path characters.")
        return cleaned

    def validate_csv_upload(
        self,
        filename: Optional[str],
        content_type: Optional[str],
        data: bytes,
    ) -> None:
        if not filename:
            raise InvalidUploadError("Filename is required for CSV upload.")
        ext = Path(filename).suffix.lower()
        if ext != ".csv":
            raise InvalidUploadError(
                f"Invalid file extension '{ext or '(none)'}'. Only .csv uploads are allowed."
            )
        ctype = (content_type or "").split(";")[0].strip().lower()
        if ctype not in _ALLOWED_CSV_CONTENT_TYPES:
            raise InvalidUploadError(f"Unsupported content type '{ctype}' for CSV upload.")
        if not data:
            raise InvalidUploadError("Uploaded CSV file is empty.")
        if len(data) > self.max_upload_bytes:
            raise InvalidUploadError(
                f"Uploaded CSV ({len(data)} bytes) exceeds max allowed size ({self.max_upload_bytes} bytes)."
            )
        try:
            data.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise InvalidUploadError("Uploaded CSV is not valid UTF-8 text.") from exc

    def build_guest_upload_key(
        self,
        original_filename: str,
        owner_sub: Optional[str] = None,
    ) -> str:
        safe_stem = self.sanitize_segment(original_filename, fallback="guests")
        if owner_sub is not None:
            safe_owner = self.sanitize_owner_sub(owner_sub)
            return f"uploads/guests/{safe_owner}/{uuid4().hex}_{safe_stem}.csv"
        return f"uploads/guests/{uuid4().hex}_{safe_stem}.csv"

    def build_export_key(
        self,
        plan_id: str,
        version: int,
        ext: str,
        revision: Optional[int] = None,
        owner_sub: Optional[str] = None,
    ) -> str:
        safe_plan = self.sanitize_plan_segment(plan_id)
        clean_ext = ext.lower().lstrip(".")
        if clean_ext not in ("csv", "json"):
            raise ValueError(f"Unsupported export format '{ext}'.")
        rev_prefix = f"r{revision}_" if revision is not None else ""
        if owner_sub is not None:
            safe_owner = self.sanitize_owner_sub(owner_sub)
            return (
                f"exports/{safe_owner}/{safe_plan}/v{version}/"
                f"{rev_prefix}{uuid4().hex}_seating.{clean_ext}"
            )
        return f"exports/{safe_plan}/v{version}/{rev_prefix}{uuid4().hex}_seating.{clean_ext}"

    def upload_guest_csv(
        self,
        filename: Optional[str],
        content_type: Optional[str],
        data: bytes,
        owner_sub: Optional[str] = None,
    ) -> str:
        """Validate and upload guest CSV bytes to a private encrypted S3 key."""
        self.validate_csv_upload(filename, content_type, data)
        key = self.build_guest_upload_key(filename or "guests.csv", owner_sub=owner_sub)
        self._put_private_object(key=key, data=data, content_type="text/csv; charset=utf-8")
        return key

    def upload_plan_export(
        self,
        plan_id: str,
        version: int,
        fmt: str,
        data: bytes,
        revision: Optional[int] = None,
        owner_sub: Optional[str] = None,
    ) -> str:
        """Upload serialized plan export bytes (CSV or JSON) to a private encrypted S3 key."""
        clean_fmt = fmt.lower()
        key = self.build_export_key(
            plan_id,
            version,
            clean_fmt,
            revision=revision,
            owner_sub=owner_sub,
        )
        ctype = "text/csv; charset=utf-8" if clean_fmt == "csv" else "application/json; charset=utf-8"
        self._put_private_object(key=key, data=data, content_type=ctype)
        return key

    def _put_private_object(self, key: str, data: bytes, content_type: str) -> None:
        try:
            self._client.put_object(
                Bucket=self.bucket_name,
                Key=key,
                Body=data,
                ContentType=content_type,
                ServerSideEncryption="AES256",
            )
        except ClientError as exc:
            err = exc.response.get("Error", {})
            code = err.get("Code", "UnknownS3Error")
            msg = err.get("Message", str(exc))
            logger.error("S3 put_object failed for key %s (%s): %s", key, code, msg)
            raise StorageServiceError(f"S3 upload failed ({code}): {msg}") from exc
        except BotoCoreError as exc:
            raise StorageServiceError(f"AWS SDK error during S3 upload: {exc}") from exc

    def generate_presigned_download_url(
        self,
        s3_key: str,
        plan_id: Optional[str] = None,
    ) -> str:
        """Generate a short-lived presigned GET URL for a private S3 object."""
        try:
            return self._client.generate_presigned_url(
                "get_object",
                Params={"Bucket": self.bucket_name, "Key": s3_key},
                ExpiresIn=self.presigned_expiry_seconds,
            )
        except ClientError as exc:
            err = exc.response.get("Error", {})
            raise StorageServiceError(
                f"Failed to generate presigned URL ({err.get('Code', 'Unknown')}): {err.get('Message', exc)}"
            ) from exc
        except BotoCoreError as exc:
            raise StorageServiceError(f"AWS SDK error generating presigned URL: {exc}") from exc

    def get_object_bytes(self, s3_key: str) -> bytes:
        """Fetch raw bytes of a private S3 object, handling missing keys cleanly."""
        try:
            resp = self._client.get_object(Bucket=self.bucket_name, Key=s3_key)
            body = resp["Body"]
            return body.read()
        except ClientError as exc:
            err = exc.response.get("Error", {})
            code = err.get("Code", "UnknownS3Error")
            if code in ("NoSuchKey", "404", "NotFound"):
                raise S3ObjectNotFoundError(f"S3 object '{s3_key}' not found.") from exc
            raise StorageServiceError(
                f"S3 download failed for '{s3_key}' ({code}): {err.get('Message', exc)}"
            ) from exc
        except BotoCoreError as exc:
            raise StorageServiceError(f"AWS SDK error downloading '{s3_key}': {exc}") from exc


class LocalObjectStorageService(S3StorageService):
    """
    In-memory S3-compatible fallback used strictly when STORAGE_BACKEND=memory
    and no real AWS_S3_BUCKET is configured, enabling full local E2E workflows.
    """

    def __init__(
        self,
        bucket_name: str = "local-dev-object-store",
        presigned_expiry_seconds: int = 300,
        max_upload_bytes: int = 5 * 1024 * 1024,
    ) -> None:
        self.bucket_name = bucket_name
        self.presigned_expiry_seconds = presigned_expiry_seconds
        self.max_upload_bytes = max_upload_bytes
        self._objects: Dict[str, bytes] = {}
        self._client = None

    def _put_private_object(self, key: str, data: bytes, content_type: str) -> None:
        self._objects[key] = bytes(data)

    def generate_presigned_download_url(
        self,
        s3_key: str,
        plan_id: Optional[str] = None,
    ) -> str:
        parts = s3_key.split("/")
        if parts[0] == "exports":
            resolved_plan = plan_id
            if not resolved_plan:
                if len(parts) >= 5:
                    resolved_plan = parts[2]
                elif len(parts) >= 3:
                    resolved_plan = parts[1]
            if resolved_plan:
                encoded_plan = urllib.parse.quote(resolved_plan, safe="")
                encoded_key = urllib.parse.quote(s3_key, safe="/")
                return (
                    f"/api/v1/seating/plans/{encoded_plan}/exports/download"
                    f"?s3_key={encoded_key}&mode=stream"
                )
        return f"local-object://{self.bucket_name}/{s3_key}"

    def get_object_bytes(self, s3_key: str) -> bytes:
        if s3_key not in self._objects:
            raise S3ObjectNotFoundError(f"Object '{s3_key}' not found in local object store.")
        return self._objects[s3_key]


_DEFAULT_S3_SERVICE: Optional[S3StorageService] = None


def get_s3_service() -> S3StorageService:
    """Return configured S3StorageService (or LocalObjectStorageService in local memory mode)."""
    global _DEFAULT_S3_SERVICE
    if _DEFAULT_S3_SERVICE is None:
        settings = get_settings()
        is_placeholder_bucket = settings.aws_s3_bucket in (
            "",
            "shaadi-seating-data-placeholder",
            "shaadi-seating-exports",
        )
        if settings.storage_backend.lower() == "memory" and is_placeholder_bucket:
            _DEFAULT_S3_SERVICE = LocalObjectStorageService(
                presigned_expiry_seconds=settings.s3_presigned_url_expiry_seconds,
                max_upload_bytes=settings.max_csv_upload_bytes,
            )
        else:
            _DEFAULT_S3_SERVICE = S3StorageService()
    return _DEFAULT_S3_SERVICE


def reset_s3_service_cache() -> None:
    global _DEFAULT_S3_SERVICE
    _DEFAULT_S3_SERVICE = None

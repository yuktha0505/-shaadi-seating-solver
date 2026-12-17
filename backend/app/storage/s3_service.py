"""
Amazon S3 service for private guest CSV uploads and seating-plan exports.

Enforces strict file type/size validation, path-traversal-safe UUID keys,
server-side encryption, private-by-default objects, and presigned download URLs.
"""

from __future__ import annotations

import logging
import re
from pathlib import Path
from typing import Any, Optional
from uuid import uuid4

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
            self._client = session.client("s3")

    @staticmethod
    def sanitize_segment(raw: str, fallback: str = "file") -> str:
        """Strip path components and unsafe characters so user input never controls S3 paths."""
        basename = Path(raw).name
        stem = Path(basename).stem
        cleaned = _SAFE_SEGMENT_RE.sub("_", stem).strip("_")
        return (cleaned[:32] if cleaned else fallback)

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

    def build_guest_upload_key(self, original_filename: str) -> str:
        safe_stem = self.sanitize_segment(original_filename, fallback="guests")
        return f"uploads/guests/{uuid4().hex}_{safe_stem}.csv"

    def build_export_key(self, plan_id: str, version: int, ext: str) -> str:
        safe_plan = self.sanitize_segment(plan_id, fallback="plan")
        clean_ext = ext.lower().lstrip(".")
        if clean_ext not in ("csv", "json"):
            raise ValueError(f"Unsupported export format '{ext}'.")
        return f"exports/{safe_plan}/v{version}/{uuid4().hex}_seating.{clean_ext}"

    def upload_guest_csv(
        self,
        filename: Optional[str],
        content_type: Optional[str],
        data: bytes,
    ) -> str:
        """Validate and upload guest CSV bytes to a private encrypted S3 key."""
        self.validate_csv_upload(filename, content_type, data)
        key = self.build_guest_upload_key(filename or "guests.csv")
        self._put_private_object(key=key, data=data, content_type="text/csv; charset=utf-8")
        return key

    def upload_plan_export(
        self,
        plan_id: str,
        version: int,
        fmt: str,
        data: bytes,
    ) -> str:
        """Upload serialized plan export bytes (CSV or JSON) to a private encrypted S3 key."""
        clean_fmt = fmt.lower()
        key = self.build_export_key(plan_id, version, clean_fmt)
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

    def generate_presigned_download_url(self, s3_key: str) -> str:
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

    def generate_presigned_download_url(self, s3_key: str) -> str:
        parts = s3_key.split("/")
        if len(parts) >= 3 and parts[0] == "exports":
            plan_seg = parts[1]
            return f"/api/v1/seating/plans/{plan_seg}/exports/download?s3_key={s3_key}&mode=stream"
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

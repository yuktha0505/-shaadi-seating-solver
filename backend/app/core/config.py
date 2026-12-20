"""Environment-based application settings with zero hardcoded credentials."""

from functools import lru_cache
from typing import List, Optional
from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application configuration loaded from environment variables or .env file."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = Field(default="Shaadi Seating Solver")
    app_env: str = Field(default="development")
    app_version: str = Field(default="0.2.0")
    log_level: str = Field(default="INFO")

    default_solver_timeout_seconds: float = Field(default=5.0, gt=0.05, le=60.0)
    default_solver_workers: int = Field(default=4, ge=1, le=16)

    storage_backend: str = Field(default="memory")
    aws_region: str = Field(default="ap-south-1")
    aws_dynamodb_table: str = Field(
        default="shaadi-seating-plans",
        validation_alias=AliasChoices("AWS_DYNAMODB_TABLE", "DYNAMODB_PLANS_TABLE"),
    )
    aws_s3_bucket: str = Field(
        default="shaadi-seating-data-placeholder",
        validation_alias=AliasChoices("AWS_S3_BUCKET", "S3_EXPORTS_BUCKET"),
    )
    aws_profile: Optional[str] = Field(default=None)
    s3_presigned_url_expiry_seconds: int = Field(default=300, ge=30, le=3600)
    max_csv_upload_bytes: int = Field(default=5 * 1024 * 1024, ge=1024, le=50 * 1024 * 1024)
    cors_origins: List[str] = Field(
        default_factory=lambda: [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:4173",
            "http://127.0.0.1:4173",
        ]
    )

    auth_enabled: Optional[bool] = Field(default=None)
    cognito_region: Optional[str] = Field(default=None)
    cognito_user_pool_id: Optional[str] = Field(default=None)
    cognito_app_client_id: Optional[str] = Field(default=None)
    cognito_jwks_cache_ttl_seconds: int = Field(default=3600, ge=60, le=86400)

    @field_validator("app_env", "storage_backend", "aws_region")
    @classmethod
    def _normalize_non_empty(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Configuration value must not be empty.")
        return cleaned

    @property
    def is_local_dev_memory_mode(self) -> bool:
        """True only for local unauthenticated development with in-memory storage."""
        return (
            self.app_env.strip().lower() == "development"
            and self.storage_backend.strip().lower() == "memory"
        )

    @property
    def effective_cognito_region(self) -> str:
        return (self.cognito_region or self.aws_region or "").strip()

    @property
    def is_auth_active(self) -> bool:
        """
        Fail-closed authentication mode resolver.
        Auth may be disabled ONLY when APP_ENV=development AND STORAGE_BACKEND=memory.
        """
        if self.is_local_dev_memory_mode:
            return bool(self.auth_enabled)
        if self.auth_enabled is False:
            raise RuntimeError(
                "AUTH_ENABLED=false is forbidden outside APP_ENV=development with STORAGE_BACKEND=memory."
            )
        return True

    def validate_auth_configuration(self) -> None:
        """Ensure authentication mode and Cognito parameters fail closed when required."""
        if not self.is_auth_active:
            return
        missing: List[str] = []
        if not self.effective_cognito_region:
            missing.append("COGNITO_REGION / AWS_REGION")
        if not (self.cognito_user_pool_id or "").strip():
            missing.append("COGNITO_USER_POOL_ID")
        if not (self.cognito_app_client_id or "").strip():
            missing.append("COGNITO_APP_CLIENT_ID")
        if missing:
            raise RuntimeError(
                "Authentication is enabled or required, but missing Cognito configuration: "
                + ", ".join(missing)
            )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()

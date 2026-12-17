"""Environment-based application settings with zero hardcoded credentials."""

from functools import lru_cache
from typing import List, Optional
from pydantic import AliasChoices, Field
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


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()

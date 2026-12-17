"""Environment-based application settings with zero hardcoded credentials."""

from functools import lru_cache
from pydantic import Field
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
    app_version: str = Field(default="0.1.0")
    log_level: str = Field(default="INFO")

    default_solver_timeout_seconds: float = Field(default=5.0, gt=0.05, le=60.0)
    default_solver_workers: int = Field(default=4, ge=1, le=16)

    aws_region: str = Field(default="ap-south-1")
    dynamodb_plans_table: str = Field(default="shaadi-seating-plans")
    s3_exports_bucket: str = Field(default="shaadi-seating-exports")
    storage_backend: str = Field(default="memory")


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()

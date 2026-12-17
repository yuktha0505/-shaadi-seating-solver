"""AWS boto3 session factory using standard credential provider chain."""

from __future__ import annotations

from typing import Optional
import boto3

from app.core.config import Settings, get_settings


def create_boto3_session(settings: Optional[Settings] = None) -> boto3.Session:
    """
    Create a boto3 Session using environment / IAM / profile credential chain.
    Never hardcodes access keys or secrets.
    """
    cfg = settings or get_settings()
    profile = cfg.aws_profile.strip() if cfg.aws_profile else None
    if profile:
        return boto3.Session(profile_name=profile, region_name=cfg.aws_region)
    return boto3.Session(region_name=cfg.aws_region)

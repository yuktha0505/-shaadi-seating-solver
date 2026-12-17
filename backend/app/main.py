"""FastAPI application entrypoint."""

from fastapi import FastAPI

from app.api.routes import router
from app.core.config import get_settings
from app.core.logging import configure_logging


def create_app() -> FastAPI:
    """Construct and configure the FastAPI application."""
    settings = get_settings()
    configure_logging(settings.log_level)

    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description=(
            "Winter-aware Indian wedding seating optimizer built with FastAPI and Google OR-Tools CP-SAT."
        ),
    )
    app.include_router(router)
    return app


app = create_app()

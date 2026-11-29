"""Runtime configuration. All secrets come from environment variables (or the repo-level .env)."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

API_ROOT = Path(__file__).resolve().parent.parent  # services/api
REPO_ROOT = API_ROOT.parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(REPO_ROOT / ".env"),), env_file_encoding="utf-8", extra="ignore"
    )

    app_env: str = "dev"
    database_url: str = f"sqlite:///{API_ROOT / 'var' / 'datanexus.db'}"
    storage_dir: str = str(API_ROOT / "var" / "objects")
    public_app_origin: str = "http://localhost:5174"
    allowed_origins: str = "http://localhost:5174,http://127.0.0.1:5174"
    cookie_secure: bool = False
    session_ttl_hours: int = 12
    login_rate_limit_per_minute: int = 30
    demo_login_enabled: bool = True
    seed_demo_data: bool = True  # load the bundled demo files into an empty demo workspace at start-up
    redis_url: str | None = None  # optional; the in-process executor is used without it

    # Upload limits
    max_upload_bytes: int = 15 * 1024 * 1024
    max_files_per_request: int = 20
    max_documents_per_workspace: int = 300
    max_zip_entries: int = 2000
    max_zip_uncompressed_bytes: int = 60 * 1024 * 1024
    max_zip_ratio: int = 120
    max_image_pixels: int = 40_000_000
    parser_timeout_seconds: int = 30

    # Jobs
    job_workers: int = 2
    job_timeout_seconds: int = 300

    # AI provider (OpenAI-compatible)
    ai_mode: str = "disabled"  # live | demo | disabled
    ai_base_url: str = ""
    ai_api_key: str = ""
    ai_model: str = ""
    # optional second OpenAI-compatible provider, tried once when the primary times out / is unreachable / 5xx / 429 / 402
    ai_fallback_base_url: str = ""
    ai_fallback_api_key: str = ""
    ai_fallback_model: str = ""
    # backup model on the PRIMARY base URL and key, tried last (reported as "fallback"); keeps failover working when the
    # separate fallback provider has no credit or is down
    ai_backup_model: str = ""
    # sent as reasoning_effort to the primary provider ("" = omit); dropped automatically if the provider rejects it
    ai_reasoning_effort: str = "low"
    ai_fallback_reasoning_effort: str = ""
    # seconds between background health probes of the primary endpoint (0 = off); see providers.ai.EndpointMonitor
    ai_health_probe_seconds: float = 20.0
    ai_max_tokens: int = 2000
    ai_timeout_seconds: float = 40.0  # extraction / general calls
    ai_command_timeout_seconds: float = 12.0  # command drawer only: short, so a stalled upstream falls back quickly
    ai_max_requests_per_session: int = 30
    ai_max_concurrent: int = 2

    # Web import
    web_import_enabled: bool = True
    web_fetch_max_bytes: int = 2 * 1024 * 1024
    web_fetch_timeout_seconds: float = 10.0
    web_fetch_max_redirects: int = 3
    web_fetch_min_interval_seconds: float = 10.0

    @property
    def origins(self) -> list[str]:
        return [o.strip() for o in self.allowed_origins.split(",") if o.strip()]

    @property
    def ai_live(self) -> bool:
        return self.ai_mode == "live" and bool(self.ai_api_key and self.ai_base_url and self.ai_model)

    @property
    def ai_backup_configured(self) -> bool:
        return self.ai_live and bool(self.ai_backup_model) and self.ai_backup_model != self.ai_model

    @property
    def ai_fallback_configured(self) -> bool:
        return bool(self.ai_fallback_api_key and self.ai_fallback_base_url and self.ai_fallback_model)


@lru_cache
def get_settings() -> Settings:
    return Settings()

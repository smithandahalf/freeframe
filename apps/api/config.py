import os
from pathlib import Path
from urllib.parse import urlparse
from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Default S3 endpoint (local MinIO). Shared between the field default and the
# consistency validator so the two can't drift.
DEFAULT_S3_ENDPOINT = "http://minio:9000"

# Every token is signed and checked with JWT_SECRET as a shared HMAC key, so
# only the HMAC algorithms work. PyJWT fails an RS/ES algorithm on the first
# token rather than at startup.
JWT_ALGORITHMS = ("HS256", "HS384", "HS512")

# Storage classes whose objects cannot be read until they are restored.
ARCHIVE_STORAGE_CLASSES = ("GLACIER", "DEEP_ARCHIVE")


def _is_aws_endpoint(url: str) -> bool:
    """True if `url`'s host is an AWS S3 endpoint (an ``*.amazonaws.com`` host)."""
    host = (urlparse(url).hostname or "").lower()
    return host == "amazonaws.com" or host.endswith(".amazonaws.com")

# Find .env file - check current dir, then project root
# __file__ = apps/api/config.py, so parent.parent = project root
def _find_env_file() -> str:
    project_root = Path(__file__).parent.parent.parent  # freeframe/
    candidates = [
        Path(".env"),
        Path(".env.local"),
        project_root / ".env",
        project_root / ".env.local",
    ]
    for p in candidates:
        if p.exists():
            return str(p.resolve())
    return ".env"

class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=_find_env_file(),
        env_file_encoding="utf-8",
        extra="ignore"  # Ignore extra env vars not in model
    )

    database_url: str
    redis_url: str
    s3_storage: str = "minio"  # "s3" for AWS S3, "minio" for local MinIO
    s3_bucket: str = "freeframe"
    s3_endpoint: str = DEFAULT_S3_ENDPOINT
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_region: str = "us-east-1"
    s3_public_endpoint: str | None = None  # External URL for presigned URLs (e.g. http://localhost:9000 when S3_ENDPOINT is http://minio:9000)
    # Another storage address for pages opened at another address (fork), as
    # "host=https://storage-url", comma-separated: e.g. a Tailscale address
    # for the app gets uploads and downloads over Tailscale, while the public
    # address keeps S3_PUBLIC_ENDPOINT.
    s3_public_endpoints_by_host: str = ""
    # Storage class for media: uploaded originals and every transcoder output.
    # Sent when the object is created (CreateMultipartUpload for an original),
    # never by the browser. Unset sends no class, so the bucket default applies;
    # MinIO and Silo refuse everything but STANDARD and REDUCED_REDUNDANCY.
    s3_storage_class: str | None = None
    jwt_secret: str
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7
    # Live event streams (GET /events/{project_id}). Authorization is checked
    # again for as long as a stream stays open, not only when it connects, so a
    # subscriber who loses access (removed from the project, deactivated, token
    # expired or revoked, project deleted or made private) stops receiving.
    # An event is never delivered on a check older than SSE_AUTH_MAX_AGE_SECONDS;
    # 0 checks before every single event. An idle stream is checked every
    # SSE_AUTH_RECHECK_SECONDS and sent a keepalive at that interval or every
    # 30 seconds, whichever is shorter. Each check is one indexed query. Token
    # expiry is exact either way: nothing is sent after the token's `exp`.
    sse_auth_max_age_seconds: float = Field(1.0, ge=0)
    sse_auth_recheck_seconds: float = Field(15.0, gt=0)
    frontend_url: str = "http://localhost:3000"
    # Extra browser origins allowed by CORS, comma-separated (in addition to the
    # frontend + localhost defaults). Set to "*" to allow any origin — handy for
    # testing on a LAN via a machine's IP; do not use "*" in production.
    cors_allow_origins: str = ""
    transcoder_engine: str = "ffmpeg"
    # Which rungs of the quality ladder to build, comma-separated. Valid names
    # are the keys of packages.transcoder.ffmpeg_transcoder.QUALITY_MAP; the
    # default is the ladder that was hardcoded before this setting existed.
    # 2160p is opt-in and not part of it.
    #
    # An instance whose reviewers all watch at full size pays for the smaller
    # rungs in encode time and in storage without anyone playing them. Rungs
    # above the source resolution are still dropped, so this cannot be used to
    # ask for more than the source has: a ladder left empty that way builds its
    # smallest rung at the source's own size.
    transcoder_qualities: str = "1080p,720p,360p"

    # Maximum size (bytes) for a single uploaded file. 0 = unlimited (no per-file cap).
    # Note: S3 multipart still caps effective size at ~10,000 parts x chunk size.
    max_upload_bytes: int = 0

    # Reaper: uploads stuck in `uploading`/`failed` longer than this are reclaimed. Hours.
    # A `failed` version whose master is still in storage (a transcode that failed)
    # is kept.
    # A version claimed as `processing` whose transcode never ran is re-dispatched
    # after this long. It must stay comfortably above the transcoder's own 4-hour
    # ceiling, or a legitimately slow encode gets a second worker on top of it.
    # 0 disables the sweep, and with it the faster one for a transcode whose worker
    # died (every two minutes, `recover_dead_transcodes`).
    stuck_processing_timeout_hours: int = 6
    # Media waits this long on the Mac Studio's queue, with no Mac answering a
    # ping, before it is sent to the NAS instead (fork; see worker_fallback).
    mac_fallback_after_seconds: int = 300
    # Watch folder (fork, tasks/watch_folder.py): where the inbox is mounted in
    # the watch-folder service, and how long a file must sit still before it is
    # taken (an export still being written keeps changing).
    watch_folder_path: str = "/watch"
    watch_folder_settle_seconds: int = 30
    # How many times one version is re-dispatched, by both of those sweeps together.
    # Once the cap is reached the version is marked failed, because nothing
    # re-queues a failed version. 0 disables the cap (the previous behaviour).
    stuck_processing_max_requeues: int = 3
    stale_upload_timeout_hours: int = 24

    # Live Room (fork). A MediaMTX container relays WebRTC: OBS publishes the
    # program feed over WHIP, browsers publish webcams and watch over WHIP/WHEP.
    # Signalling goes through the app's own origin under /live-media; media
    # goes straight to MediaMTX's one UDP port. Off by default.
    live_enabled: bool = False
    # MediaMTX's control API, reachable only on the compose network.
    live_api_url: str = "http://mediamtx:9997"
    # STUN for browsers behind NAT; comma-separated, empty for none.
    live_stun_urls: str = "stun:stun.l.google.com:19302"
    # The home connection's upload, in kbps (fork): Auto steps viewers up
    # only while the room's estimated use leaves room under 85% of it. Set
    # it to your measured upload; the default is deliberately cautious.
    live_upload_kbps: int = 20_000
    # The most the room learns the upload to be (fork): it starts at
    # LIVE_UPLOAD_KBPS and raises its estimate only while the extra is
    # carried cleanly, never above this.
    live_upload_max_kbps: int = 35_000
    # What OBS sends (HD), in kbps, until someone watching HD reports it.
    live_hd_kbps: int = 8_000
    # What makes the lighter copies until an admin chooses in Settings (fork):
    # automatic, hardware or software (live/encode.sh).
    live_encoder: str = "automatic"
    # Cloudflare TURN (fork): a relay for viewers whose network blocks a direct
    # path to MediaMTX (some cellular carriers, strict office firewalls). Free
    # up to Cloudflare's monthly allowance. Both from Cloudflare's dashboard,
    # Realtime, TURN: the key's id and its API token (a secret). Empty: off.
    cloudflare_turn_key_id: str = ""
    cloudflare_turn_api_token: str = ""
    # Claude for the AI helpers (fork): Smart cleanup of transcripts and the
    # like. Empty: those helpers say they aren't set up. The key comes from a
    # Claude Console organization (a Max plan's monthly API credits work).
    anthropic_api_key: str = ""
    ai_model: str = "claude-sonnet-5-5"
    #: The sound library describer (fork): a simple job, so the cheapest model.
    ai_sfx_model: str = "claude-haiku-5-5"
    # Fork: "Update now" in the version checker writes a request here; a
    # task on the NAS (deploy/nas-update-watch.sh) picks it up, runs
    # nas-update.sh, and writes its progress back. Empty: no button.
    update_request_dir: str = "/update-requests"
    # The GitHub repo and branch this server updates from: what "Update
    # available" compares the running version against.
    update_repo: str = "smithandahalf/freeframe"
    update_branch: str = "main"
    mac_app_update_branch: str = ""  # Optional separate source for Review builds
    #: The project this fork came from (fork): Settings shows how far behind it is.
    upstream_repo: str = "Techiebutler/freeframe"
    upstream_branch: str = "main"
    #: A GitHub token that can read Actions on update_repo (fork): lets the
    #: server fetch the newest Review for Mac build and offer it for download.
    #: Without it, "Get the Mac app" opens the build's page on GitHub.
    mac_app_github_token: str = ""
    #: A GitHub token for the server's own checks (fork): the update and
    #: upstream checks and the Mac app build. Without one GitHub allows 60
    #: calls an hour for the whole network; with one, 5,000. Any read-only
    #: token works; MAC_APP_GITHUB_TOKEN is used when this isn't set.
    github_token: str = ""
    # The sound effects library (fork): a folder of sound files, mounted
    # read-only (docker-compose.sfx.yml, from SFX_LIBRARY_HOST on the NAS).
    sfx_library_path: str = "/sfx"

    # Speech-to-text (fork). Transcription runs on a separate Whisper worker
    # (workers/transcriber, on the Mac Studio) that consumes `transcription_queue`.
    # Off by default: with no such worker running, queued jobs would only time out.
    transcription_enabled: bool = False
    transcription_queue: str = "transcription"
    # Model the worker should load; the worker maps it to its backend's name.
    whisper_model: str = "large-v3-turbo"
    # Language for automatic transcriptions (ISO 639-1, e.g. "en"). "auto" or
    # empty lets Whisper detect it, which misfires on music, noise and quiet
    # passages, so English is the default. The Transcript tab can pick another
    # language for any one transcription.
    whisper_language: str = "en"
    # New versions that finish transcoding are transcribed automatically when
    # this is on; older ones only when someone presses Transcribe.
    transcription_auto: bool = True
    # A job not answered in this long is marked failed so it can be retried
    # (the worker was off, or crashed mid-job). Minutes.
    transcription_timeout_minutes: int = 360

    # Documents (fork): a PDF longer than this has only its first pages rendered.
    document_max_pages: int = 500

    # Retention GC: rows soft-deleted (deleted_at) longer than this are hard-deleted and their
    # S3 objects reclaimed. Days. 0 (or negative) DISABLES the sweep (matches the reaper convention).
    soft_delete_retention_days: int = 30

    # Orphan S3 sweeper (issue #65 follow-up): reclaim bucket keys under raw/ + processed/ that no
    # MediaFile row owns. 0 = disabled. When > 0, only keys whose S3 LastModified is older than this
    # many hours are considered, so in-flight / just-committed uploads are never mistaken for orphans.
    orphan_sweep_grace_hours: int = 0
    # Report-only by default: when False the sweeper only LOGS what it would delete; set True to delete.
    orphan_sweep_delete: bool = False
    # Refuse to delete when more than this share of the keys scanned look orphaned. A database that
    # is empty, wrong or half-migrated makes the whole bucket look unowned, and that shape is a high
    # orphan ratio rather than a zero-length live-set, so the empty-set check alone does not catch it.
    # Raise it deliberately (1.0 disables the floor) for a first clean-up of a genuinely dirty bucket,
    # after reading the report-only output.
    orphan_sweep_max_orphan_ratio: float = 0.5

    # Worker concurrency settings
    transcoding_concurrency: int = 2  # Number of concurrent video transcoding jobs
    email_concurrency: int = 2  # Number of concurrent email sending jobs
    
    # Email settings - supports AWS SES or any SMTP server
    # If mail_provider is "ses", uses AWS SES with aws_mail_* credentials
    # If mail_provider is "smtp", uses standard SMTP with smtp_* settings
    mail_provider: str = "ses"  # "ses" or "smtp"
    mail_from_address: str = "noreply@example.com"
    # Blank means "follow the instance branding org name" (see
    # services/branding_service.resolve_org_name). Set it to pin a fixed
    # display name regardless of branding.
    mail_from_name: str = ""

    # Outgoing webhook (tasks/webhook_tasks.py). Unset WEBHOOK_URL = off. Set by
    # whoever controls the instance's environment, never by a user, so it is not
    # a request-forgery primitive for an ordinary account.
    webhook_url: str = ""
    # HMAC-SHA256 key for the X-FreeFrame-Signature header. Blank sends no
    # signature header.
    webhook_secret: str = ""
    # Comma-separated event names to send; see tasks.webhook_tasks.WEBHOOK_EVENT_NAMES.
    webhook_events: str = "transcode_complete,transcode_failed"

    # AWS SES settings
    aws_mail_access_key_id: str | None = None
    aws_mail_secret_access_key: str | None = None
    aws_mail_region: str = "ap-south-1"
    
    # SMTP settings (for non-SES providers like SendGrid, Mailgun, self-hosted)
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_user: str | None = None
    smtp_password: str | None = None
    smtp_use_tls: bool = True

    @field_validator("s3_storage_class")
    @classmethod
    def _check_s3_storage_class(cls, value: str | None) -> str | None:
        """Normalise S3_STORAGE_CLASS, and refuse a class FreeFrame cannot read.

        Only the archive classes are refused: every object is streamed or
        downloaded directly, and these need a restore before any read. Anything
        else is passed through, because providers name their own tiers.
        """
        value = (value or "").strip().upper()
        if not value:
            return None
        if value in ARCHIVE_STORAGE_CLASSES:
            raise ValueError(
                f"S3_STORAGE_CLASS={value} is an archive class. FreeFrame reads "
                f"media directly, and objects in {value} need a restore before "
                f"they can be read. Leave it unset or pick a class that can be "
                f"read immediately."
            )
        return value

    @field_validator("jwt_secret")
    @classmethod
    def _check_jwt_secret(cls, value: str) -> str:
        """Refuse to start with an empty JWT_SECRET.

        PyJWT rejects an empty HMAC key on every encode and decode, which would
        show up as a 500 on sign-in and on every request carrying a bearer
        token. (python-jose accepted it, so anyone could sign a valid token.)
        """
        if not value.strip():
            raise ValueError(
                "JWT_SECRET is empty. Set it to a long random string, for "
                "example the output of `openssl rand -hex 64`."
            )
        return value

    @field_validator("jwt_algorithm")
    @classmethod
    def _check_jwt_algorithm(cls, value: str) -> str:
        if value not in JWT_ALGORITHMS:
            raise ValueError(
                f"JWT_ALGORITHM must be one of {', '.join(JWT_ALGORITHMS)}, not {value!r}. "
                f"Tokens are signed with JWT_SECRET as a shared key."
            )
        return value

    @model_validator(mode="after")
    def _check_s3_endpoint_consistency(self):
        """Fail loud on `S3_STORAGE=s3` + a real custom (non-AWS) `S3_ENDPOINT`.

        In `s3` mode the client talks to native AWS and S3_ENDPOINT is ignored,
        so pairing it with an R2/B2/MinIO URL would silently route to AWS. An
        untouched default and any `*.amazonaws.com` endpoint are harmless and
        allowed; a custom non-AWS endpoint is a misconfiguration.
        """
        if self.s3_storage.lower() == "s3":
            endpoint = (self.s3_endpoint or "").strip()
            if endpoint and endpoint != DEFAULT_S3_ENDPOINT and not _is_aws_endpoint(endpoint):
                raise ValueError(
                    f"S3_STORAGE=s3 selects native AWS S3 and ignores S3_ENDPOINT, but "
                    f"S3_ENDPOINT is set to a non-AWS URL ({endpoint!r}). To use a custom "
                    f"S3-compatible endpoint (MinIO, Cloudflare R2, Backblaze B2, "
                    f"DigitalOcean Spaces), set S3_STORAGE=minio. To use native AWS S3, "
                    f"leave S3_ENDPOINT unset."
                )
        return self

    @property
    def frontend_origin(self) -> str:
        """`frontend_url` reduced to a bare `scheme://host[:port]` origin.

        A browser's Origin header never carries a path, so a sub-path
        deployment (FRONTEND_URL=https://host/freeframe) has to be matched
        against https://host — using the raw URL means no CORS check ever
        matches. Falls back to the configured value when it isn't parseable
        as an absolute URL.
        """
        from urllib.parse import urlparse
        raw = (self.frontend_url or "").strip()
        parsed = urlparse(raw)
        if not parsed.scheme or not parsed.netloc:
            return raw
        return f"{parsed.scheme}://{parsed.netloc}"

    @property
    def cors_allows_any_origin(self) -> bool:
        """CORS_ALLOW_ORIGINS contains "*"."""
        return "*" in [o.strip() for o in self.cors_allow_origins.split(",")]

    @property
    def cors_origins(self) -> list[str]:
        """Every browser origin allowed by CORS when `cors_allows_any_origin` is off.

        The single list behind both the API's CORS middleware (main.py) and the
        bucket CORS rules set at startup (s3_service.ensure_bucket_exists), so an
        origin allowed to call the API can also upload and play media. A store
        that enforces bucket CORS (Silo, Garage) refuses every other origin.
        """
        extra = [o.strip() for o in self.cors_allow_origins.split(",") if o.strip()]
        candidates = [
            # A sub-path deployment puts a path in FRONTEND_URL; an Origin
            # header never has one, so match against the bare origin.
            self.frontend_origin,
            "http://localhost:3000",
            "http://localhost:3001",
            *extra,
        ]
        return list(dict.fromkeys(o for o in candidates if o))

settings = Settings()

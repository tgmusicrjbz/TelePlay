"""
FastAPI main application with Telegram MTProto client lifecycle.
"""
import logging
import asyncio
import secrets
import time
import traceback
from contextlib import asynccontextmanager
from .performance import ListCompression, record_timings
from fastapi import FastAPI, Request, Form
from fastapi.middleware.cors import CORSMiddleware
from .static_assets import ReleaseAssets
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
from sqlalchemy import text

from fastapi.responses import FileResponse, RedirectResponse, JSONResponse
from urllib.parse import urlencode
import os

logging.getLogger("pyrogram").setLevel(logging.INFO)

from .config import get_settings
from .database import verify_database_schema, engine
from .telegram import start_telegram_client, stop_telegram_client
from .downloader import link_importer
from .drive_importer import drive_importer
from .drive_exporter import drive_exporter
from .tts import tts_queue
from . import speech_review
from .stt import stt_queue
from .routers.stt_diagnostics import router as speech_diagnostics_router
from .monitoring import source_monitor_service, telegram_monitor_pool
from .media_studio import media_studio
from .security_headers import browser_security_headers
from .routers import files_router, folders_router, streaming_router, auth_router, tv_router, playlists_router, accounts_router, tts_router, stt_router, packs_router, bot_messages_router, admin_groups_router, instagram_router, rooms_router, shares_router, shares_short_router, group_cabinets_router
from .routers.lyrics import router as lyrics_router
from .routers.delivery import router as delivery_router
from .routers.media_studio import router as media_studio_router
from .routers.link_automation import router as link_automation_router
from .routers.remote import api as remote_api
from .routers.bot_inbox import router as bot_inbox_router
from .routers.remote_keys import router as remote_keys_router

settings = get_settings()

# Rate limiter - uses IP address by default
limiter = Limiter(key_func=get_remote_address)


logger = logging.getLogger(__name__)


def _caption_updates(rows):
    import json
    from .caption_metadata import extract_tags_from_caption

    changes = []
    for file_id, description, settings_json in rows:
        try:
            exclusions = json.loads(settings_json or "[]")
        except (TypeError, ValueError):
            exclusions = []
        tags = extract_tags_from_caption(description, exclusions if isinstance(exclusions, list) else [])
        if tags:
            changes.append(dict(target_id=file_id, caption=description,
                                tags_json=json.dumps(tags, ensure_ascii=False)))
    return changes


async def backfill_caption_tags() -> None:
    """Bound memory and release the connection while processing each batch."""
    from sqlalchemy import bindparam, or_, select, update
    from .database import async_session
    from .models import AppSetting, File, User

    marker = "caption_tag_backfill_v1"
    empty = or_(File.tags_json.is_(None), File.tags_json == "", File.tags_json == "[]")
    batch = (select(File.id, File.description, User.tag_exclusions_json)
             .join(User, User.id == File.user_id)
             .where(File.description.isnot(None), empty).order_by(File.id).limit(128))
    # Do not overwrite captions or tags edited after the read.
    save = update(File.__table__).where(
        File.id == bindparam("target_id"), File.description == bindparam("caption"), empty,
    ).values(tags_json=bindparam("tags_json"))
    changed = 0
    last_id = None
    async with async_session() as db:
        if await db.get(AppSetting, marker) is not None:
            return
        while True:
            rows = (await db.execute(batch if last_id is None else batch.where(File.id > last_id))).all()
            if not rows:
                break
            last_id = rows[-1].id
            await db.commit()
            changes = await asyncio.to_thread(_caption_updates, rows)
            if changes:
                result = await db.execute(save, changes)
                changed += max(0, result.rowcount)
                await db.commit()
        await db.merge(AppSetting(key=marker, value="done"))
        await db.commit()
    logger.info("Caption tag backfill completed: updated=%s", changed)


async def run_startup_maintenance() -> None:
    """Run non-critical migrations after the API has become available.

    Caption tag backfill used to scan every untagged file synchronously on every
    process start. Libraries naturally contain many captions without tags, so
    that query grew forever and delayed the health endpoint and web boot. The
    marker makes the migration one-shot while keeping it safe for upgrades.
    """
    await asyncio.sleep(2)
    try:
        await backfill_caption_tags()
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.warning("Background caption tag backfill failed", exc_info=True)

    if not settings.local_dev_mode:
        try:
            from .link_batch_reports import retry_pending_batch_reports
            await retry_pending_batch_reports()
        except Exception:
            logger.warning("Pending link batch reports could not be sent", exc_info=True)
        try:
            from .instagram_inbox import ensure_instagram_token_fresh, refresh_instagram_connection_health
            await ensure_instagram_token_fresh()
            await refresh_instagram_connection_health()
        except Exception:
            logger.warning("Instagram token refresh or connection health check failed", exc_info=True)


async def persist_error_log(request_id: str, method: str, path: str, message: str, trace: str | None = None):
    """Best-effort persistence that must never hide the original response."""
    try:
        from .database import async_session
        from .models import ErrorLog
        async with async_session() as db:
            db.add(ErrorLog(
                error_id=request_id[:16], method=method[:12], path=path[:512],
                message=message[:2000] or "Unknown server error",
                traceback=trace[-12000:] if trace else None,
            ))
            await db.commit()
    except Exception:
        logger.exception("Could not persist request error [%s]", request_id)


async def start_external_workers() -> None:
    """Let the UI and database-backed routes serve while Telegram reconnects."""
    delay = 2
    while True:
        try:
            await start_telegram_client()
            break
        except Exception:
            logger.exception("Telegram unavailable, retrying in %s seconds", delay)
            await asyncio.sleep(delay)
            delay = min(delay * 2, 60)

    # Start dependent jobs only after the main client can deliver their results.
    # A worker failure must not restart an already connected client.
    try:
        await start_dependent_workers()
    except Exception:
        logger.exception("External worker startup failed")


async def start_dependent_workers() -> None:
    logger.info("Telegram client started")
    if link_importer.available:
        try:
            await link_importer.start()
            from .instagram_inbox import recover_stale_instagram_events
            await recover_stale_instagram_events()
        except Exception:
            logger.exception("Background link importer could not start; the rest of the app remains available")
    await drive_importer.start()
    await drive_exporter.start()
    await media_studio.recover()
    # Recovery also supports users who configured only personal Gemini keys.
    await tts_queue.start()
    await stt_queue.start()
    try:
        await speech_review.recover()
    except Exception:
        logger.exception("Could not resume Telegram speech questions")
    if telegram_monitor_pool.available:
        try:
            await telegram_monitor_pool.start()
        except Exception:
            logger.exception("Telegram monitor accounts could not start; non-Telegram monitors remain available")
    await source_monitor_service.start()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan - verify DB and start/stop external workers."""
    started_at = time.monotonic()
    logger.info("Starting کمد Backend...")
    logger.info(
        "Database target: host=%s port=%s pool=%s",
        engine.url.host or "local",
        engine.url.port or "default",
        type(engine.sync_engine.pool).__name__,
    )
    logger.info("Runtime port: PORT=%s fallback=%s", os.getenv("PORT", "unset"), settings.server_port)
    for attempt in range(1, 7):
        try:
            await verify_database_schema()
            break
        except Exception:
            if attempt == 6:
                logger.exception("Database verification failed after 6 attempts")
                raise
            delay = min(2 ** attempt, 10)
            logger.warning(
                "Database is temporarily unavailable; retrying in %s seconds (%s/6)",
                delay,
                attempt,
                exc_info=True,
            )
            await asyncio.sleep(delay)
    logger.info("Database migration revision verified in %.3fs", time.monotonic() - started_at)
    if not settings.data_encryption_key:
        logger.warning("DATA_ENCRYPTION_KEY is not configured; persistent secrets still use the JWT compatibility key")
    try:
        from .secret_rotation import rotate_persisted_user_secrets
        rotated, unreadable = await rotate_persisted_user_secrets()
        if rotated or unreadable:
            logger.info("Persistent secret rotation finished: rotated=%s unreadable=%s", rotated, unreadable)
    except Exception:
        logger.exception("Persistent secret rotation failed; startup will continue with the configured key ring")
    logger.info("Startup checks completed in %.3fs", time.monotonic() - started_at)
    tasks = [asyncio.create_task(run_startup_maintenance(), name="startup-maintenance")]
    if settings.local_dev_mode:
        logger.warning("Local development mode is active: external Telegram, Drive and monitor workers are disabled")
    else:
        from .instagram_inbox import run_instagram_token_refresh_scheduler
        from .lyrics_worker import run_lyrics_backfill
        from .gemini_catalog import monitor_models
        tasks.append(asyncio.create_task(monitor_models(), name="gemini-model-catalog"))
        tasks.append(asyncio.create_task(start_external_workers(), name="external-startup"))
        tasks.append(asyncio.create_task(run_instagram_token_refresh_scheduler(), name="instagram-token-refresh"))
        tasks.append(asyncio.create_task(run_lyrics_backfill(), name="lyrics-backfill"))

    try:
        yield
    finally:
        logger.info("Shutting down...")
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if not settings.local_dev_mode:
            await source_monitor_service.stop()
            await telegram_monitor_pool.stop()
            await drive_importer.stop()
            await drive_exporter.stop()
            await media_studio.stop()
            await link_importer.stop()
            await tts_queue.stop()
            await stt_queue.stop()
            await speech_review.stop()
            await stop_telegram_client()
            logger.info("Telegram client stopped")


app = FastAPI(
    title="کمد API",
    description="Stream files from Telegram to Android TV and Web",
    version="1.0.0",
    lifespan=lifespan,
)

# Add rate limiter to app state
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


# Apply the size threshold before BaseHTTPMiddleware wraps JSON in a stream.
app.add_middleware(ListCompression)


@app.middleware("http")
async def track_unexpected_errors(request: Request, call_next):
    """Attach a trace ID to responses and persist unexpected failures for admins."""
    request_id = secrets.token_hex(6)
    started_at = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception as error:
        logger.exception("Unhandled request error [%s] %s %s", request_id, request.method, request.url.path)
        await persist_error_log(request_id, request.method, request.url.path, str(error) or error.__class__.__name__, traceback.format_exc())
        return JSONResponse(
            status_code=500,
            content={"detail": "یک خطای پیش‌بینی‌نشده رخ داد.", "error_id": request_id},
            headers={"X-Request-ID": request_id},
        )
    if response.status_code >= 500 and request.url.path != "/ready":
        logger.error("Server error response [%s] %s %s -> %s", request_id, request.method, request.url.path, response.status_code)
        await persist_error_log(request_id, request.method, request.url.path, f"HTTP {response.status_code} response")
    response.headers["X-Request-ID"] = request_id
    if request.url.path == "/health":
        response.headers["Cache-Control"] = "no-store"
    duration_ms = (time.perf_counter() - started_at) * 1000
    if 200 <= response.status_code < 300:
        record_timings(request, duration_ms)
    response.headers["Server-Timing"] = f'app;dur={duration_ms:.1f}'
    if duration_ms >= 1500 and not request.url.path.startswith("/api/stream/"):
        logger.warning(
            "Slow request [%s] %s %s -> %s in %.1fms",
            request_id, request.method, request.url.path, response.status_code, duration_ms,
        )
    return response

# CORS middleware - Properly configured for production
# List allowed origins explicitly instead of using "*"
allowed_origins = [
    settings.web_base_url,  # Your web app domain
    "http://localhost:3000",  # Dev frontend
    "http://localhost:5173",  # Vite dev server
    "http://127.0.0.1:3000",
    "http://127.0.0.1:5173",
    "https://localhost",  # Bundled Capacitor Android app
    "capacitor://localhost",  # Reserved for a future iOS build
]

if os.getenv("RAILWAY_SERVICE_ID") == "9f178acf-b587-4be0-b450-0288eb227d39":
    allowed_origins.extend(["https://komod.rjbzmhd.ir", "https://komod.up.railway.app"])

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "Range", "X-Workspace-User", "X-Komod-Device-ID", "X-Komod-Device-Model", "X-Komod-Vault-Token"],
    expose_headers=["ETag", "Content-Range", "Accept-Ranges", "Content-Length", "X-Request-ID", "X-Komod-OTP-Required", "Server-Timing"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    """Add security headers to all responses."""
    response = await call_next(request)
    secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    response.headers.update(browser_security_headers(request.url.path, secure=secure))
    return response


# Include routers
app.include_router(auth_router, prefix="/api")
app.include_router(files_router, prefix="/api")
app.include_router(folders_router, prefix="/api")
app.include_router(streaming_router, prefix="/api")
app.include_router(lyrics_router, prefix="/api")
app.include_router(tv_router, prefix="/api")
app.include_router(playlists_router, prefix="/api")
app.include_router(accounts_router, prefix="/api")
app.include_router(tts_router, prefix="/api")
app.include_router(stt_router, prefix="/api")
app.include_router(speech_diagnostics_router, prefix="/api")
app.include_router(packs_router, prefix="/api")
app.include_router(bot_messages_router, prefix="/api")
app.include_router(admin_groups_router, prefix="/api")
app.include_router(delivery_router, prefix="/api")
app.include_router(instagram_router, prefix="/api")
app.include_router(rooms_router, prefix="/api")
app.include_router(shares_router, prefix="/api")
app.include_router(shares_short_router)
app.include_router(group_cabinets_router, prefix="/api")
app.include_router(media_studio_router, prefix="/api")
app.include_router(link_automation_router, prefix="/api")
app.include_router(bot_inbox_router, prefix="/api")
app.include_router(remote_keys_router, prefix="/api")
app.mount("/api/v1", remote_api)





@app.get("/health")
async def health():
    """Health check for container orchestration."""
    return {"status": "healthy"}


@app.get("/ready")
async def readiness():
    """Report readiness only when the core database dependency accepts queries."""
    started = time.perf_counter()
    try:
        async with asyncio.timeout(8):
            async with engine.connect() as connection:
                connected = time.perf_counter()
                await connection.execute(text("SELECT 1"))
                queried = time.perf_counter()
    except Exception:
        logger.warning("Readiness database probe failed", exc_info=True)
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "database": "unavailable"},
            headers={"Cache-Control": "no-store"},
        )
    return JSONResponse(
        content={
            "status": "ready",
            "database": "ok",
            "checkout_ms": round((connected - started) * 1000, 2),
            "query_ms": round((queried - connected) * 1000, 2),
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        },
        headers={"Cache-Control": "no-store"},
    )


@app.post("/share-target")
async def receive_shared_link(
    title: str = Form(""),
    text: str = Form(""),
    url: str = Form(""),
):
    """Receive links shared to the installed PWA and continue in the import UI."""
    query = urlencode({"share-target": "1", "title": title, "text": text, "url": url})
    return RedirectResponse(url=f"/?{query}", status_code=303)


# ... imports ...

# Mount static files (assets) - checking if directory exists first to avoid dev errors
if os.path.exists("app/static/assets"):
    # Compress only the built frontend. Media streams and range requests
    # must keep their original byte offsets and streaming behavior.
    assets = ReleaseAssets(directory="app/static/assets")
    app.mount("/assets", assets, name="assets")

# ... (API routers are included above) ...

@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    """Serve the React SPA for any non-API routes."""
    # API routes are already handled by routers above
    if full_path == "api" or full_path.startswith("api/"):
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail="API Endpoint not found")

    # Check if the file exists in static directory (e.g. logo.png, favicon.ico)
    static_file_path = f"app/static/{full_path}"
    if os.path.exists(static_file_path) and os.path.isfile(static_file_path):
        headers = {"Cache-Control": "no-cache, no-store, must-revalidate"} if full_path in {"sw.js", "boot.js", "build-info.json", "index.html"} else None
        return FileResponse(static_file_path, headers=headers)
        
    # Serve index.html for generic SPA routes
    if os.path.exists("app/static/index.html"):
        return FileResponse(
            "app/static/index.html",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )
        
    return {"message": "Backend running. Frontend not built/mounted (dev mode)."}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "app.main:app",
        host=settings.server_host,
        port=settings.server_port,
        reload=True
    )

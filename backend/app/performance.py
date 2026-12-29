"""Small process-local rolling summaries. Never retain paths, queries or identities."""

from collections import deque
from math import ceil
from time import monotonic

from starlette.datastructures import Headers
from starlette.middleware.gzip import GZipMiddleware

from .static_assets import encodings

LISTS = {
    "/api/files": "فهرست فایل‌ها",
    "/api/files/ids": "شناسهٔ فایل‌ها",
    "/api/files/bootstrap": "شروع کتابخانه",
    "/api/folders": "کشوها",
    "/api/folders/tree": "درخت کشوها",
    "/api/packs": "بسته‌ها",
    "/api/playlists": "فهرست‌های پخش",
}
CLIENT = {
    "library": "نمایش فایل‌ها",
    "search": "نمایش نتایج جست‌وجو",
    "play": "شروع پخش",
    "buffer": "مکث برای بارگیری",
}
_samples = {key: deque(maxlen=512) for key in (*LISTS, *CLIENT)}


class ListCompression:
    """Leave media ranges, event streams, static assets and credentials untouched."""

    def __init__(self, app):
        self.app = app
        self.compressed = GZipMiddleware(app, minimum_size=2048, compresslevel=3)

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] == "http"
            and scope["method"] == "GET"
            and scope["path"] in LISTS
        ):
            headers = Headers(scope=scope)
            if "range" not in headers and "gzip" in encodings(
                headers.get("accept-encoding", "")
            ):
                return await self.compressed(scope, receive, send)
        return await self.app(scope, receive, send)


def record_timings(request, duration_ms):
    now = monotonic()
    path = request.url.path
    if request.method == "GET" and path in LISTS:
        _samples[path].append((now, round(duration_ms)))
    header = request.headers.get("x-komod-timing", "")
    if (
        not header
        or len(header) > 96
        or not getattr(request.state, "signed_in_user", None)
    ):
        return
    for pair in header.split(",")[:4]:
        name, _, value = pair.partition("=")
        if (
            name in CLIENT
            and value.isascii()
            and value.isdecimal()
            and 0 < int(value) <= 60000
        ):
            _samples[name].append((now, int(value)))


def timing_summary():
    cutoff = monotonic() - 3600
    rows = []
    for name, samples in _samples.items():
        while samples and samples[0][0] < cutoff:
            samples.popleft()
        if samples:
            values = sorted(value for _, value in samples)
            n = len(values)
            label = (
                ("سرور · " + LISTS[name])
                if name in LISTS
                else ("مرورگر · " + CLIENT[name])
            )
            rows.append(
                {
                    "label": label,
                    "count": n,
                    "p50": values[ceil(n * 0.5) - 1],
                    "p95": values[ceil(n * 0.95) - 1],
                }
            )
    return rows

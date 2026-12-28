"""Static delivery for the monolithic Railway image."""
import mimetypes
import re

from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles

VERSIONED = re.compile(r"[\w.-]+-[\w-]{8,}\.(?:js|css|woff2?|ttf|png|webp|svg|jpe?g)")


def encodings(header):
    quality = {}
    for item in header.lower().split(","):
        name, _, params = item.partition(";")
        try:
            quality[name.strip()] = float(params.strip().removeprefix("q=")) if params else 1
        except ValueError:
            continue
    def weight(name):
        return quality.get(name, quality.get("*", 0))
    return [name for name in sorted(("br", "gzip"), key=weight, reverse=True) if weight(name) > 0]


class ReleaseAssets(StaticFiles):
    async def get_response(self, path, scope):
        if path.endswith((".gz", ".br")):
            raise HTTPException(404)
        if not VERSIONED.fullmatch(path):
            return await super().get_response(path, scope)
        headers = Headers(scope=scope)
        response = None
        if "range" not in headers and path.endswith((".js", ".css", ".svg")):
            for encoding in encodings(headers.get("accept-encoding", "")):
                suffix = ".br" if encoding == "br" else ".gz"
                try:
                    response = await super().get_response(path + suffix, scope)
                except HTTPException as exc:
                    if exc.status_code != 404:
                        raise
                    continue
                if response.status_code != 304:
                    response.headers["Content-Type"] = mimetypes.guess_type(path)[0] or "application/octet-stream"
                    response.headers["Content-Encoding"] = encoding
                break
        if response is None:
            response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        response.headers.add_vary_header("Accept-Encoding")
        return response

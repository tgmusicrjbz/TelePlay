"""Build identifiers shown to administrators for deployment checks."""

import hashlib
import json
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def get_build_info() -> dict[str, str | None]:
    app_directory = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for source in sorted(app_directory.rglob("*.py")):
        digest.update(source.relative_to(app_directory).as_posix().encode("utf-8"))
        digest.update(source.read_bytes())

    frontend = {}
    try:
        frontend = json.loads((app_directory / "static" / "build-info.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass

    return {
        "version": frontend.get("version"),
        "frontend_build": frontend.get("build_id"),
        "backend_build": digest.hexdigest()[:12],
    }

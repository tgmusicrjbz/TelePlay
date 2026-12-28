"""Measure public Komod resources over the current route. Requires curl and Python 3.9+."""
import argparse
import concurrent.futures
import json
import re
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ORIGIN = "https://komod.rjbzmhd.ir"
FIELDS = "http_code time_namelookup time_connect time_appconnect time_starttransfer time_total size_download http_version".split()


def probe(path):
    with tempfile.TemporaryDirectory() as folder:
        body = Path(folder, "body")
        headers = Path(folder, "headers")
        proc = subprocess.run([
            "curl", "-q", "-sS", "--compressed", "--connect-timeout", "8",
            "--max-time", "30", "-D", str(headers), "-o", str(body),
            "-w", " ".join("%{" + key + "}" for key in FIELDS), ORIGIN + path,
        ], capture_output=True, text=True)
        row = dict(zip(FIELDS, proc.stdout.split()))
        row.update(path=path, curl_exit=proc.returncode)
        if headers.exists():
            for line in headers.read_text(encoding="latin1").splitlines():
                key, _, value = line.partition(":")
                if key.lower() in {"x-railway-edge", "server-timing", "cache-control",
                                   "content-encoding", "x-railway-request-id", "content-type"}:
                    row[key.lower()] = value.strip()
        html = ""
        if body.exists() and row.get("http_code") == "200":
            if path == "/":
                html = body.read_text(encoding="utf8", errors="replace")
            if path == "/ready":
                try:
                    row["db_ms"] = json.loads(body.read_bytes()).get("latency_ms")
                except (ValueError, AttributeError):
                    pass
        return row, html


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("network", help="Label for the current connection")
    parser.add_argument("--runs", type=int, default=3)
    args = parser.parse_args()
    previous = set()
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        for run in range(args.runs):
            stamp = datetime.now(timezone.utc).isoformat()
            home, html = probe("/")
            assets = set(re.findall(r'["\'](/assets/[\w.-]+\.(?:js|css))["\']', html))
            paths = ["/health", "/ready", "/boot.js", *sorted(assets | previous)]
            for row, _ in [(home, html), *pool.map(probe, paths)]:
                print(json.dumps(dict(network=args.network, utc=stamp, run=run+1,
                                      previous_only=row["path"] in previous - assets and bool(assets),
                                      **row)), flush=True)
            if assets:
                previous = assets


if __name__ == "__main__":
    main()

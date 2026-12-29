"""Local cold-start smoke test. Build web first. Requires Python Playwright and Chrome."""

import gzip
import json
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from statistics import median
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

calls = []
user = {
    "id": 1,
    "first_name": "Local",
    "username": "fixture",
    "is_admin": False,
    "storage_channel_configured": True,
    "is_active": True,
    "telegram_id": 111,
}
files = [
    {
        "id": i,
        "file_name": f"Track-{i}",
        "file_type": "audio",
        "file_size": 1024,
        "tags": [],
        "is_favorite": False,
        "stream_url": f"/api/stream/{i}",
        "user_id": 1,
        "created_at": "2026-01-01",
    }
    for i in range(1, 51)
]


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/") or path == "/health":
            calls.append(path)
            obj = {
                "/api/auth/me": user,
                "/api/files": {"files": files, "total": 50, "page": 1, "per_page": 50},
                "/api/health": {"status": "ok"},
                "/api/files/1": dict(files[0], is_favorite=True),
            }.get(path, [])
            data = json.dumps(obj).encode()
            mime = "application/json"
        else:
            f = Path(self.translate_path(self.path))
            if path == "/":
                f = f / "index.html"
            if not f.is_file():
                return self.send_error(404)
            data = f.read_bytes()
            mime = self.guess_type(str(f))
        output = gzip.compress(data, 3)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(output)))
        self.end_headers()
        try:
            self.wfile.write(output)
        except (ConnectionResetError, BrokenPipeError):
            pass

    def do_PATCH(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        time.sleep(1)
        self.do_GET()


def measure(browser, url):
    calls.clear()
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        is_mobile=True,
        has_touch=True,
        service_workers="block",
    )
    page = ctx.new_page()
    page.add_init_script(
        "localStorage.setItem('access_token','fixture');localStorage.setItem('user',"
        + json.dumps(json.dumps(user))
        + ");"
    )
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)[:180]))
    session = ctx.new_cdp_session(page)
    session.send("Emulation.setCPUThrottlingRate", {"rate": 4})
    session.send("Network.enable")
    session.send(
        "Network.emulateNetworkConditions",
        {
            "offline": False,
            "latency": 150,
            "downloadThroughput": 200000,
            "uploadThroughput": 90000,
        },
    )
    page.goto(url, wait_until="commit")
    card = page.locator('[data-file-id="1"]').first
    card.wait_for(timeout=30000)
    first = round(page.evaluate("performance.now()"))
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert calls.count("/api/auth/me") == 1, calls
    star = card.locator("[aria-pressed]").first
    calls.clear()
    # Measure from the DOM click, excluding Playwright actionability checks.
    latency = star.evaluate("""button => new Promise(resolve => {
        const start=performance.now();
        const observer=new MutationObserver(()=>{
            if (button.getAttribute('aria-pressed')==='true') {
                observer.disconnect();
                resolve(Math.round(performance.now()-start));
            }
        });
        observer.observe(button,{attributes:true});
        setTimeout(()=>resolve(5000),5000);
        button.click();
    })""")
    page.wait_for_timeout(1800)
    assert not errors, errors
    assert page.locator("[data-file-id]").count() == 50
    assert latency < 1000, latency
    assert star.get_attribute("aria-pressed") == "true"
    assert calls.count("/api/files/1") == 1 and not {
        "/api/files",
        "/api/packs",
        "/api/folders",
    }.intersection(calls), calls
    print(f"First card {first} ms, optimistic star {latency} ms")
    ctx.close()
    return first, latency


if __name__ == "__main__":
    dist = Path(__file__).resolve().parents[1] / "dist"
    assert (dist / "index.html").exists(), "Run npm run build first"
    with (
        ThreadingHTTPServer(
            ("127.0.0.1", 0), partial(Handler, directory=str(dist))
        ) as server,
        sync_playwright() as pw,
    ):
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            browser = pw.chromium.launch(
                channel="chrome",
                headless=True,
                args=["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
            )
            runs = [
                measure(browser, "http://127.0.0.1:" + str(server.server_port))
                for _ in range(3)
            ]
            print("Medians (ms)", [median(values) for values in zip(*runs)])
            browser.close()
        finally:
            server.shutdown()

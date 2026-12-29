"""Exercise production startup failures locally with Chrome and simulated media."""

import runpy
import tempfile
import time
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

fixture = runpy.run_path(str(Path(__file__).with_name("test-slow-mobile.py")))
dist = Path(__file__).resolve().parents[1] / "dist"


class Mirror(fixture["Handler"]):
    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()


class Handler(fixture["Handler"]):
    def end_headers(self):
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy", "script-src 'self' https://telegram.org"
        )
        super().end_headers()

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/":
            self.server.loads += 1
        if self.server.mode == "slow" and path.startswith("/assets/FileBrowser-"):
            time.sleep(6)
        if self.server.mode == "proxy" and path == "/index.html":
            self.server.probes += 1
            if self.server.probes == 1:
                data = b'<div id="root"></div><script src="/boot.js"></script>'
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(data)
                return
        target = {
            "style": "/assets/index-",
            "entry": "/assets/index-",
            "chunk": "/assets/FileBrowser-",
            "proxy": "/assets/FileBrowser-",
            "boot": "/boot.js",
            "permanent": "/assets/index-",
        }.get(self.server.mode)
        ext = ".css" if self.server.mode == "style" else ".js"
        if target and path.startswith(target) and path.endswith(ext):
            self.server.hits += 1
            # Fail both speculative modulepreload and the first real import.
            if (
                self.server.hits == 1
                or self.server.mode == "permanent"
                or (self.server.mode in {"chunk", "proxy"} and self.server.loads == 1)
            ):
                return self.send_error(503)
        if self.server.mode == "api" and path == "/api/files" and self.server.hits < 2:
            self.server.hits += 1
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<html>Gateway unavailable</html>")
            return
        try:
            super().do_GET()
        except ConnectionAbortedError:
            pass  # The browser aborted the old navigation during recovery.


def exercise(server, browser, mode):
    server.hits = server.probes = server.loads = 0
    server.mode = mode
    url = f"http://127.0.0.1:{server.server_port}/?tab=files#local"
    installed = mode in ("offline", "mirror", "corrupt")
    ctx = browser.new_context(
        viewport={"width": 360, "height": 800},
        is_mobile=True,
        has_touch=True,
        service_workers="allow" if installed else "block",
    )
    page = ctx.new_page()
    page.set_default_timeout(12500)
    page.add_init_script("""if (!sessionStorage.fixtureReady) { sessionStorage.fixtureReady='1'; localStorage.setItem('user',JSON.stringify({id:1,storage_channel_configured:true})); }
    if (!location.search.includes('recover=') && navigator.onLine) {
        localStorage.setItem('access_token','fixture');
        localStorage.setItem('komod-offline-mutations-v1','[]');
    }
    window.readyEvents=0;window.addEventListener("komod-app-ready",()=>{
        document.documentElement.dataset.readyEvents=String(++window.readyEvents);
    });
    navigator.serviceWorker.addEventListener("controllerchange",()=>{
        document.documentElement.dataset.controlled="true";
    });""")
    ready = page.locator('html[data-ready-events="1"]')
    try:
        page.goto(url, wait_until="commit")
        banner = page.locator("#komod-startup-status")
        if mode == "slow":
            banner.wait_for()
            assert not page.locator("[data-komod-boot]:visible").count()
            assert not page.locator("#komod-reload:visible").count()
            assert page.locator(".komod-boot-spinner:visible").count() == 1
            page.screenshot(
                path=str(Path(tempfile.gettempdir()) / "komod-test-loading.png")
            )
        if mode == "api":
            page.get_by_text(
                "دریافت کامل فهرست ممکن نشد.", exact=False
            ).first.wait_for()
            assert not page.get_by_text("چیزی پیدا نشد").count()
            page.get_by_role("alert").get_by_role("button").click()
        if mode == "permanent":
            page.locator("#komod-recovery").wait_for()
            page.wait_for_timeout(2300)
            assert server.loads == 2
            server.mode = "normal"
            page.locator("#komod-recovery").click()
        page.locator('[data-file-id="1"]').first.wait_for()
        ready.wait_for()
        if installed:
            page.locator('html[data-controlled="true"]').wait_for(timeout=25000)
        if mode in ("mirror", "corrupt"):
            # A cache entry can have the correct key and MIME type but a
            # different response URL (CDN), or an invalid script body.
            page.evaluate(
                """async mirror=>{
                const name=(await caches.keys()).find(key=>key.startsWith('komod-shell-'));
                const cache=await caches.open(name);
                const path=document.querySelector('meta[name="komod-library-module"]').content;
                const response=mirror ? await fetch(mirror+path)
                    : new Response('throw Error("broken chunk")',{headers:{'Content-Type':'text/javascript'}});
                await cache.put(path,response);
            }""",
                server.mirror if mode == "mirror" else None,
            )
        if mode == "offline":
            # Use the actual installed service worker. Lose the primary copy of
            # index.html, then start again with no connection to the origin.
            page.evaluate("""async()=>{
                const name=(await caches.keys()).find(key=>key.startsWith('komod-shell-'));
                const cache=await caches.open(name);
                await cache.put('/index.html',new Response('<html>truncated',{headers:{'Content-Type':'text/html'}}));
            }""")
        if installed:
            # Repair a corrupt module online, then prove the fix survives offline.
            launches = [False, True] if mode == "corrupt" else [True]
            for offline in launches:
                ctx.set_offline(offline)
                page.reload(wait_until="commit")
                page.locator('[data-file-id="1"]').first.wait_for()
                ready.wait_for()
                assert "recover=" not in page.url
        assert not banner.is_visible()
        assert page.evaluate(
            "localStorage.getItem('access_token')==='fixture' && localStorage.getItem('komod-offline-mutations-v1')==='[]'"
        )
        assert "tab=files" in page.url and page.url.endswith("#local")
        if mode == "proxy":
            assert server.probes == 2
        if mode == "boot" or mode == "style":
            assert server.hits == 2
        expected = (
            3
            if mode == "permanent"
            else 2
            if mode in ("entry", "chunk", "proxy")
            else 1
        )
        assert server.loads == expected
        print(mode, "ok", server.loads, "navigation(s)")
    except Exception:
        print(
            mode,
            "failed",
            page.url,
            server.hits,
            server.loads,
            page.locator("body").inner_text()[:190],
        )
        raise
    finally:
        ctx.close()


if __name__ == "__main__":
    with (
        ThreadingHTTPServer(
            ("127.0.0.1", 0), partial(Handler, directory=str(dist))
        ) as server,
        ThreadingHTTPServer(
            ("127.0.0.1", 0), partial(Mirror, directory=str(dist))
        ) as mirror,
        sync_playwright() as pw,
    ):
        Thread(target=server.serve_forever, daemon=True).start()
        server.mirror = f"http://127.0.0.1:{mirror.server_port}"
        Thread(target=mirror.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(
            channel="chrome",
            headless=True,
            args=["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
        )
        try:
            for mode in (
                "slow",
                "style",
                "entry",
                "chunk",
                "proxy",
                "boot",
                "permanent",
                "api",
                "offline",
                "mirror",
                "corrupt",
            ):
                exercise(server, browser, mode)
        finally:
            browser.close()
            server.shutdown()
            mirror.shutdown()

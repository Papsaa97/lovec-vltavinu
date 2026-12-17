#!/usr/bin/env python3
"""Komplexní Playwright E2E testy pro Lovec Vltavínů v2."""

import base64
import functools
import http.server
import json
import os
import socketserver
import threading
import xml.etree.ElementTree as ET
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SCREENSHOT_DIR = os.environ.get("SCREENSHOT_DIR")

# Validní 1x1 PNG (červený a modrý/zelený pixel pro ověření fotek a dlaždic)
TINY_PNG_BYTES = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC"
)
TINY_PNG_B64 = base64.b64encode(TINY_PNG_BYTES).decode("ascii")
TINY_DATA_URL = f"data:image/png;base64,{TINY_PNG_B64}"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml",
        ".js": "application/javascript",
        ".mjs": "application/javascript",
        ".css": "text/css",
    }

    def log_message(self, format, *args):
        pass


class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


def start_server():
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    server = ThreadedHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def maybe_screenshot(page, name: str):
    if not SCREENSHOT_DIR:
        return
    out_dir = Path(SCREENSHOT_DIR)
    out_dir.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(out_dir / f"{name}.png"))


def install_mock_routes(context):
    def handle_route(route):
        url = route.request.url
        if "tile.openstreetmap.org" in url or "arcgisonline.com" in url:
            route.fulfill(status=200, content_type="image/png", body=TINY_PNG_BYTES)
        elif "fonts.googleapis.com" in url:
            route.fulfill(status=200, content_type="text/css", body="")
        elif "fonts.gstatic.com" in url:
            route.fulfill(status=200, content_type="font/woff2", body=b"")
        else:
            route.continue_()

    context.route("**/*", handle_route)


GPS_MOCK_SCRIPT = """
(() => {
    window.__gpsMock = { watchCalls: 0, clearCalls: 0, nextId: 1, callbacks: {} };
    Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
            watchPosition(success, error, opts) {
                const id = window.__gpsMock.nextId++;
                window.__gpsMock.watchCalls++;
                window.__gpsMock.callbacks[id] = success;
                setTimeout(() => {
                    if (window.__gpsMock.callbacks[id]) {
                        success({
                            coords: { latitude: 48.8180, longitude: 14.5620, accuracy: 12 },
                            timestamp: Date.now()
                        });
                    }
                }, 20);
                return id;
            },
            clearWatch(id) {
                window.__gpsMock.clearCalls++;
                delete window.__gpsMock.callbacks[id];
            },
            getCurrentPosition(success) {
                success({
                    coords: { latitude: 48.8180, longitude: 14.5620, accuracy: 12 },
                    timestamp: Date.now()
                });
            }
        }
    });
})();
"""


def run_tests():
    server, base_url = start_server()
    tmp_img = ROOT / "tests" / "_tmp_test_photo.png"
    tmp_img.write_bytes(TINY_PNG_BYTES)

    console_errors = []
    console_warnings = []
    page_errors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            context = browser.new_context(
                viewport={"width": 390, "height": 844},
                has_touch=True,
                is_mobile=True,
            )
            install_mock_routes(context)
            context.add_init_script(GPS_MOCK_SCRIPT)

            page = context.new_page()
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on(
                "console",
                lambda msg: (
                    console_errors.append(msg.text)
                    if msg.type == "error"
                    else console_warnings.append(msg.text)
                    if msg.type == "warning"
                    else None
                ),
            )

            # 1. Start aplikace a kontrola 0 chyb/varování v konzoli
            page.goto(base_url, wait_until="networkidle")
            assert page.title() == "Lovec Vltavínů - Pro Edice"
            assert page.locator("#startup-modal.open").is_visible()
            page.locator("#startup-modal button[data-action='close-modals']").click()
            assert not page.locator("#startup-modal.open").is_visible()

            # Ověření všech 6 oblastí v Průvodci oblastmi (včetně Chebska)
            region_cards = page.locator("#page-home [data-region]")
            assert region_cards.count() == 6, f"Očekáváno 6 oblastí, nalezeno {region_cards.count()}"
            maybe_screenshot(page, "01_home_light")

            # Otevření oblasti Chebsko a přechod na mapu
            page.locator("#page-home [data-region='cheb']").click()
            assert page.locator("#region-modal.open").is_visible()
            assert "Cheb" in page.locator("#reg-title").inner_text()
            page.locator("#btn-region-to-map").click()
            assert page.locator("#page-map.active").is_visible()

            # 2. Zapnutí GPS sledování + uložení nálezu s fotkou do IndexedDB
            page.locator("#btn-locate").click()
            page.wait_for_function("() => document.querySelector('#btn-locate').classList.contains('gps-active')")
            assert page.locator("#btn-stop-gps").is_visible()

            page.locator("#btn-add-find").click()
            assert page.locator("#add-modal.open").is_visible()
            assert not page.locator("#btn-delete-find").is_visible()
            assert not page.locator("#btn-remove-photo").is_visible()

            page.fill("#find-name", "Ježek E2E & <test>")
            page.fill("#find-weight", "12.34")
            page.fill("#find-note", "Nalezeno v pískovně & po dešti <ok>")
            page.set_input_files("#find-photo", str(tmp_img))
            page.wait_for_function("() => !document.querySelector('#photo-preview').classList.contains('hidden')")
            assert page.locator("#btn-remove-photo").is_visible()

            page.locator("#btn-save-find").click()
            page.locator("#backup-prompt-modal.open").wait_for(state="visible")
            page.locator("#backup-prompt-modal button[data-action='close-modals']").click()

            # Kontrola IndexedDB vs localStorage
            storage_check = page.evaluate("""async () => {
                const rawLs = localStorage.getItem('vltavinLovecFinds');
                const finds = JSON.parse(rawLs);
                const db = await new Promise((res, rej) => {
                    const req = indexedDB.open('lovecVltavinuDB', 1);
                    req.onsuccess = () => res(req.result);
                    req.onerror = () => rej(req.error);
                });
                const photos = await new Promise((res) => {
                    const tx = db.transaction('photos', 'readonly');
                    const r = tx.objectStore('photos').getAll();
                    r.onsuccess = () => res(r.result);
                });
                return { rawLs, finds, photoCount: photos.length, photoSize: photos[0]?.blob?.size || 0 };
            }""")
            assert len(storage_check["finds"]) == 1
            assert storage_check["finds"][0]["hasPhoto"] is True
            assert "data:image" not in storage_check["rawLs"]
            assert storage_check["photoCount"] == 1
            assert storage_check["photoSize"] > 0

            # Reload stránky -> fotka se načte z IndexedDB v seznamu i galerii
            page.reload(wait_until="networkidle")
            assert not page.locator("#startup-modal.open").is_visible()
            page.locator("#nav-logbook").click()
            page.wait_for_function(
                "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }"
            )
            assert "IndexedDB: 1 fotek" in page.locator("#storage-indicator").inner_text()
            maybe_screenshot(page, "05_logbook_indexeddb")

            # Galerie
            page.locator("#btn-view-gallery").click()
            page.wait_for_function(
                "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }"
            )
            page.locator("#btn-view-list").click()

            # 3. Editace nálezu a odebrání fotky
            page.locator("[data-find-action='edit']").first.click()
            assert page.locator("#add-modal.open").is_visible()
            assert page.locator("#btn-delete-find").is_visible()
            page.wait_for_function("() => !document.querySelector('#photo-preview').classList.contains('hidden')")
            assert page.locator("#btn-remove-photo").is_visible()
            page.locator("#btn-remove-photo").click()
            assert page.locator("#photo-preview").evaluate("el => el.classList.contains('hidden')")
            page.locator("#btn-save-find").click()
            page.locator("#backup-prompt-modal.open").wait_for(state="visible")
            page.locator("#backup-prompt-modal button[data-action='close-modals']").click()

            page.reload(wait_until="networkidle")
            idb_after_remove = page.evaluate("""async () => {
                const finds = JSON.parse(localStorage.getItem('vltavinLovecFinds'));
                const db = await new Promise((res) => { const r = indexedDB.open('lovecVltavinuDB', 1); r.onsuccess = () => res(r.result); });
                const count = await new Promise((res) => {
                    const tx = db.transaction('photos', 'readonly');
                    const r = tx.objectStore('photos').count();
                    r.onsuccess = () => res(r.result);
                });
                return { hasPhoto: finds[0].hasPhoto, count };
            }""")
            assert idb_after_remove["hasPhoto"] is False
            assert idb_after_remove["count"] == 0

            # 4. Automatická migrace ze starého localStorage formátu (inline base64 image)
            page.evaluate(f"""() => {{
                localStorage.setItem('vltavinLovecFinds', JSON.stringify([{{
                    id: 1700000000123,
                    date: '24.11.2025',
                    lat: 48.818,
                    lng: 14.562,
                    customName: 'Migrovaný nález',
                    weight: '4.2',
                    note: 'Ze starého localStorage',
                    image: {json.dumps(TINY_DATA_URL)}
                }}]));
            }}""")
            page.reload(wait_until="networkidle")
            page.locator("#nav-logbook").click()
            page.wait_for_function(
                "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }"
            )
            migrated_check = page.evaluate("""() => {
                const raw = localStorage.getItem('vltavinLovecFinds');
                const parsed = JSON.parse(raw);
                return { raw, hasPhoto: parsed[0].hasPhoto, hasInlineImage: 'image' in parsed[0] };
            }""")
            assert "data:image" not in migrated_check["raw"]
            assert migrated_check["hasPhoto"] is True
            assert migrated_check["hasInlineImage"] is False

            # 5. Tmavý režim + satelitní mapa BEZ inverze + tmavý formulář
            page.locator("#nav-home").click()
            page.locator("#theme-toggle-btn").click()  # system -> light
            page.locator("#theme-toggle-btn").click()  # light -> dark
            assert page.evaluate("() => document.documentElement.classList.contains('dark')")

            page.locator("#nav-map").click()
            page.locator("#btn-locate").click()
            page.wait_for_function("() => document.querySelector('#btn-locate').classList.contains('gps-active')")
            osm_filter = page.evaluate("""() => {
                const el = document.querySelector('.osm-tiles');
                return el ? getComputedStyle(el).filter : '';
            }""")
            assert "invert" in osm_filter, f"OSM má být v dark modu invertované, bylo: {osm_filter}"

            # Přepnutí na satelitní vrstvu -> NESMÍ mít invert filtr
            page.locator("#btn-layers").click()
            sat_filter = page.evaluate("""() => {
                const layers = [...document.querySelectorAll('.leaflet-layer')];
                return layers.map(l => ({ cls: l.className, filter: getComputedStyle(l).filter }));
            }""")
            assert len(sat_filter) == 1
            assert sat_filter[0]["filter"] == "none", f"Satelit nesmí být invertovaný: {sat_filter}"

            # Tlačítko '+' má stále zelenou barvu i v tmavém režimu
            add_btn_bg = page.evaluate("() => getComputedStyle(document.querySelector('#btn-add-find')).backgroundColor")
            assert add_btn_bg == "rgb(22, 163, 74)", f"Neočekávaná barva '+': {add_btn_bg}"
            page.wait_for_timeout(350)
            maybe_screenshot(page, "02_map_dark_satellite")

            # 6. Databáze: řazení A-Z a Nejbližší + editace souřadnic a zachování rizik
            page.locator("#nav-list").click()
            assert page.locator("#db-total-count").inner_text() == "199"

            page.locator("[data-sort='az']").click()
            first_az = page.locator("#sites-list-container [data-site-index] .font-bold").first.inner_text()
            assert first_az.startswith("B"), f"A-Z řazení: první byla {first_az}"

            page.locator("[data-sort='nearest']").click()
            assert page.locator("#sort-ref-label").is_visible()
            dists = page.evaluate("""() =>
                [...document.querySelectorAll('[data-site-dist]')].slice(0, 15).map(el => Number(el.dataset.siteDist))
            """)
            assert dists == sorted(dists), f"Vzdálenosti nejsou seřazeny vzestupně: {dists}"
            maybe_screenshot(page, "03_database_nearest")

            # Editace Čertovy Stěny -> ověření zachování "NPR Zákaz!", řádku Hloubka, tmavých vstupů a souřadnic
            page.fill("#list-search-input", "Čertova")
            page.locator("#sites-list-container [data-site-index]").first.click()
            assert page.locator("#site-modal.open").is_visible()
            assert "NPR Zákaz!" in page.locator("#modal-risks").inner_text()
            assert page.locator("#val-depth").is_visible()

            page.locator("#btn-edit-site").click()
            assert page.locator("#site-form-modal.open").is_visible()
            input_bg = page.evaluate("() => getComputedStyle(document.querySelector('#site-name')).backgroundColor")
            assert input_bg != "rgb(255, 255, 255)", f"Input v dark modu nesmí být bílý: {input_bg}"

            page.fill("#site-short", "Upraveno E2E")
            maybe_screenshot(page, "04_site_edit_dark")
            page.locator("#btn-save-site").click()
            page.locator("#backup-prompt-modal button[data-action='close-modals']").click()

            page.locator("#sites-list-container [data-site-index]").first.click()
            assert "NPR Zákaz!" in page.locator("#modal-risks").inner_text()
            page.locator("#site-modal button[data-action='close-modals']").click()

            # 7. Vypnutí GPS sledování
            page.locator("#nav-map").click()
            prev_clear = page.evaluate("() => window.__gpsMock.clearCalls")
            page.locator("#btn-stop-gps").click()
            after_clear = page.evaluate("() => window.__gpsMock.clearCalls")
            assert after_clear == prev_clear + 1
            assert not page.locator("#btn-locate").evaluate("el => el.classList.contains('gps-active')")
            assert not page.locator("#btn-stop-gps").is_visible()

            # 8. XSS, blokování cizího image URL při importu & GPX/JSON export
            page.locator("#nav-logbook").click()

            # Test exportu GPX
            with page.expect_download() as dl_gpx:
                page.locator("#btn-export-gpx").click()
            gpx_path = dl_gpx.value.path()
            gpx_xml = Path(gpx_path).read_text("utf-8")
            root = ET.fromstring(gpx_xml)
            assert root.tag.endswith("gpx")

            # Test exportu JSON vč. fotky z IndexedDB
            with page.expect_download() as dl_json:
                page.locator("#btn-export-full").click()
            exported = json.loads(Path(dl_json.value.path()).read_text("utf-8"))
            assert exported["version"] == 3
            assert exported["finds"][0]["image"] == TINY_DATA_URL

            # Import s XSS a zakázaným URL obrázku
            evil_payload = {
                "sites": [{"name": "<b>XSS Site</b><img src=x onerror=window.__xss=1>", "lat": 48.9, "lng": 14.5, "type": "safe"}],
                "finds": [
                    {
                        "id": 1700000000555,
                        "lat": 48.8,
                        "lng": 14.5,
                        "customName": "<img src=x onerror='window.__xss=1'>Útok",
                        "note": "A & B <test>",
                        "image": "https://evil.example/tracker.png",
                    },
                    {
                        "id": 1700000000556,
                        "lat": 48.82,
                        "lng": 14.52,
                        "customName": "Bezpečná fotka",
                        "image": TINY_DATA_URL,
                    },
                ],
            }
            evil_file = ROOT / "tests" / "_tmp_import.json"
            evil_file.write_text(json.dumps(evil_payload), encoding="utf-8")
            page.once("dialog", lambda d: d.accept())
            page.set_input_files("#import-file-input", str(evil_file))
            page.wait_for_function("() => document.querySelector('#logbook-list').innerText.includes('Bezpečná fotka')")
            assert page.evaluate("() => window.__xss") is None
            assert page.locator("img[src='https://evil.example/tracker.png']").count() == 0

            # 9. Skutečný offline reload přes Service Worker
            sw_ok = page.evaluate("""async () => {
                if (!('serviceWorker' in navigator)) return false;
                await navigator.serviceWorker.ready;
                return true;
            }""")
            assert sw_ok, "Service Worker se nepřipravil"
            page.reload(wait_until="networkidle")
            has_ctrl = page.evaluate("() => Boolean(navigator.serviceWorker.controller)")
            assert has_ctrl, "Stránku po reloadu neřídí Service Worker controller"

            # Přepnout prohlížeč do OFFLINE režimu a reloadnout stránku
            context.set_offline(True)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("() => document.querySelector('#total-finds-home').innerText === '2'")

            # Ověření načteného lokálního CSS i SVG ikon offline
            body_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
            assert body_bg == "rgb(17, 24, 39)", f"Offline CSS v dark modu neaplikováno: {body_bg}"
            icon_w = page.evaluate("() => document.querySelector('#nav-home svg.icon').getBoundingClientRect().width")
            assert icon_w > 10, f"Offline SVG ikona se nevykreslila: width={icon_w}"

            # Přechod do Zápisníku offline a načtení fotky z IndexedDB
            page.locator("#nav-logbook").click()
            page.wait_for_function(
                "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }"
            )

            assert not page_errors, f"Neočekávané page errors: {page_errors}"
            assert not console_errors, f"Neočekávané console errors: {console_errors}"
            assert not console_warnings, f"Neočekávané console warnings: {console_warnings}"
            print("VŠECHNY E2E TESTY PROŠLY (0 console errors, 0 warnings, offline SW + IndexedDB OK)!")
            browser.close()
    finally:
        tmp_img.unlink(missing_ok=True)
        (ROOT / "tests" / "_tmp_import.json").unlink(missing_ok=True)
        server.shutdown()


if __name__ == "__main__":
    run_tests()

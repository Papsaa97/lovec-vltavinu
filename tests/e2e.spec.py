#!/usr/bin/env python3
"""Komplexní Playwright E2E testy pro Lovec Vltavínů v3 (Terénní edice)."""

import base64
import functools
import http.server
import json
import os
import socketserver
import threading
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SCREENSHOT_DIR = os.environ.get("SCREENSHOT_DIR")

TINY_PNG_BYTES = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC"
)
TINY_PNG_B64 = base64.b64encode(TINY_PNG_BYTES).decode("ascii")
TINY_DATA_URL = f"data:image/png;base64,{TINY_PNG_B64}"


def build_mock_weather_json():
    base = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) - timedelta(hours=72)
    times = [(base + timedelta(hours=i)).strftime("%Y-%m-%dT%H:00") for i in range(120)]
    precip = [1.4 if 52 <= i <= 60 else 0.0 for i in range(120)]
    return json.dumps({
        "current": {
            "time": times[72],
            "temperature_2m": 14.6,
            "precipitation": 0.0
        },
        "hourly": {
            "time": times,
            "precipitation": precip
        }
    }).encode("utf-8")


MOCK_WEATHER_BODY = build_mock_weather_json()


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml",
        ".js": "application/javascript",
        ".mjs": "application/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
        ".gz": "application/gzip",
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
    page.wait_for_timeout(250)
    out_dir = Path(SCREENSHOT_DIR)
    out_dir.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(out_dir / f"{name}.png"))


def install_mock_routes(context, font_cdn_requests):
    def handle_route(route):
        url = route.request.url
        if any(h in url for h in ("tile.openstreetmap.org", "arcgisonline.com", "opentopomap.org")):
            route.fulfill(
                status=200,
                headers={"Access-Control-Allow-Origin": "*"},
                content_type="image/png",
                body=TINY_PNG_BYTES,
            )
        elif "mapy.geology.cz" in url:
            if "/identify" in url:
                body = json.dumps({
                    "results": [{
                        "layerId": 2,
                        "attributes": {
                            "Hornina": "písčito-hlinitý sediment",
                            "Horninový typ": "sediment nezpevněný",
                            "Útvar": "NEOGÉN",
                            "Geneze": "fluviální",
                            "Region": "jihočeské pánve - terciér"
                        }
                    }]
                }).encode("utf-8")
                route.fulfill(
                    status=200,
                    headers={"Access-Control-Allow-Origin": "*", "Vary": "Origin"},
                    content_type="application/json",
                    body=body,
                )
            else:
                route.fulfill(
                    status=200,
                    headers={"Access-Control-Allow-Origin": "*", "Vary": "Origin"},
                    content_type="image/png",
                    body=TINY_PNG_BYTES,
                )
        elif "gis.nature.cz" in url:
            if "/identify" in url:
                if "14.27" in url and "48.6" in url:
                    body = json.dumps({
                        "results": [{
                            "layerId": 0,
                            "attributes": {
                                "KOD": "2461",
                                "KATEGORIE": "NPR",
                                "NAZEV": "Čertova stěna-Luč",
                                "URL_USOP": "https://drusop.aopk.gov.cz/ost/chrobjekty/zchru/index.php?MZCHU&SHOW_ONE=1&CIS=2461"
                            }
                        }]
                    }).encode("utf-8")
                else:
                    body = b'{"results":[]}'
                route.fulfill(
                    status=200,
                    headers={"Access-Control-Allow-Origin": "*", "Vary": "Origin"},
                    content_type="application/json",
                    body=body,
                )
            else:
                route.fulfill(
                    status=200,
                    headers={"Access-Control-Allow-Origin": "*", "Vary": "Origin"},
                    content_type="image/png",
                    body=TINY_PNG_BYTES,
                )
        elif any(h in url for h in ("ags.cuzk.gov.cz", "services.cuzk.gov.cz", "mze.gov.cz", "eagri.cz")):
            route.fulfill(
                status=200,
                headers={"Access-Control-Allow-Origin": "*", "Vary": "Origin"},
                content_type="image/png",
                body=TINY_PNG_BYTES,
            )
        elif "api.open-meteo.com" in url:
            route.fulfill(
                status=200,
                headers={"Access-Control-Allow-Origin": "*"},
                content_type="application/json",
                body=MOCK_WEATHER_BODY,
            )
        elif "fonts.googleapis.com" in url or "fonts.gstatic.com" in url:
            font_cdn_requests.append(url)
            route.abort()
        else:
            route.continue_()

    context.route("**/*", handle_route)


DEVICE_MOCK_SCRIPT = """
(() => {
    window.__gpsMock = {
        watchCalls: 0,
        clearCalls: 0,
        nextId: 1,
        callbacks: {},
        emit(lat, lng, accuracy = 8) {
            for (const cb of Object.values(this.callbacks)) {
                cb({
                    coords: { latitude: lat, longitude: lng, accuracy },
                    timestamp: Date.now()
                });
            }
        }
    };
    Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
            watchPosition(success) {
                const id = window.__gpsMock.nextId++;
                window.__gpsMock.watchCalls++;
                window.__gpsMock.callbacks[id] = success;
                setTimeout(() => {
                    if (window.__gpsMock.callbacks[id]) {
                        success({
                            coords: { latitude: 48.8180, longitude: 14.5620, accuracy: 10 },
                            timestamp: Date.now()
                        });
                    }
                }, 15);
                return id;
            },
            clearWatch(id) {
                window.__gpsMock.clearCalls++;
                delete window.__gpsMock.callbacks[id];
            },
            getCurrentPosition(success) {
                success({
                    coords: { latitude: 48.8180, longitude: 14.5620, accuracy: 10 },
                    timestamp: Date.now()
                });
            }
        }
    });

    window.__wakeLockActive = false;
    Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
            async request() {
                window.__wakeLockActive = true;
                const listeners = [];
                return {
                    released: false,
                    addEventListener(ev, fn) { if (ev === 'release') listeners.push(fn); },
                    async release() {
                        window.__wakeLockActive = false;
                        this.released = true;
                        listeners.forEach(fn => fn());
                    }
                };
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
    font_cdn_requests = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            context = browser.new_context(
                viewport={"width": 390, "height": 844},
                has_touch=True,
                is_mobile=True,
            )
            install_mock_routes(context, font_cdn_requests)
            context.add_init_script(DEVICE_MOCK_SCRIPT)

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

            # 1. Start aplikace, 6 oblastí, lokální fonty a čistá konzole
            page.goto(base_url, wait_until="networkidle")
            assert page.title() == "Lovec Vltavínů - Pro Edice"
            assert page.locator("#startup-modal.open").is_visible()
            page.locator("#startup-modal button[data-action='close-modals']").click()
            assert not page.locator("#startup-modal.open").is_visible()

            loaded_fonts = page.evaluate("""async () => {
                await document.fonts.ready;
                return [...document.fonts]
                    .filter(f => f.status === 'loaded')
                    .map(f => f.family.replace(/['"]/g, ''));
            }""")
            assert "Inter" in loaded_fonts, f"Lokální font Inter se nenačetl: {loaded_fonts}"
            assert "Rajdhani" in loaded_fonts, f"Lokální font Rajdhani se nenačetl: {loaded_fonts}"
            assert font_cdn_requests == [], f"Neočekávané požadavky na externí fonty: {font_cdn_requests}"

            assert page.locator("#page-home [data-region]").count() == 6
            maybe_screenshot(page, "01_home_v3")

            # 2. Směrový radar -> Detail lokality -> Počasí „Po dešti“, ČGS geologie & Mapy.cz odkazy
            page.locator("#nav-map").click()
            page.locator("#radar-panel").wait_for(state="visible")
            assert page.locator(".marker-cluster").count() > 0, "Očekáváno shlukování bodů při oddálení"
            page.locator("#radar-panel").click()
            page.locator("#site-modal.open").wait_for(state="visible")
            page.wait_for_function(
                "() => document.querySelector('#weather-badge').textContent.includes('Ideální po dešti')"
            )
            page.wait_for_function(
                "() => document.querySelector('#site-geology-badge').textContent.includes('ČGS')"
            )
            assert not page.locator("#site-aopk-box").is_visible(), "Chlum - Sever nesmí zobrazovat AOPK varování"
            assert "mm" in page.locator("#weather-72h").inner_text()
            mapy_href = page.locator("#link-site-mapycz").get_attribute("href")
            assert "mapy.cz/zakladni" in mapy_href
            maybe_screenshot(page, "02_site_weather_mapycz")
            page.locator("#site-modal button[data-action='close-modals']").click()

            # 3. GPS stopař výpravy („česání pole“) + Wake Lock + záznam bodů
            page.locator("#btn-track").click()
            page.locator("#track-hud").wait_for(state="visible")
            page.wait_for_function("() => document.querySelector('#btn-locate').classList.contains('gps-active')")
            assert page.evaluate("() => window.__wakeLockActive") is True
            assert page.locator("#wakelock-badge").is_visible()

            # Simulace chůze po řádcích na poli v Chlumu (~230 m)
            page.evaluate("""() => {
                window.__gpsMock.emit(48.8180, 14.5620, 6);
                window.__gpsMock.emit(48.8190, 14.5620, 6);
                window.__gpsMock.emit(48.8200, 14.5625, 6);
            }""")
            page.wait_for_function("() => !document.querySelector('#track-hud-dist').innerText.startsWith('0')")
            maybe_screenshot(page, "03_map_tracker_hud")

            # Ukončit a uložit výpravu
            page.locator("#btn-track-finish").click()
            page.wait_for_function("() => document.querySelector('#track-hud').classList.contains('hidden')")
            assert page.evaluate("() => window.__wakeLockActive") is False

            # 4. Offline stažení dlaždic aktuálního výřezu (s pojmenováním oblasti a odhadem MB)
            page.locator("#btn-map-tools").click()
            page.locator("#btn-offline-tiles").click()
            page.locator("#offline-modal.open").wait_for(state="visible")
            assert "MB" in page.locator("#offline-plan-size").inner_text()
            page.fill("#offline-region-name", "Pole Chlum")
            page.locator("#btn-download-tiles").click()
            page.wait_for_function(
                "() => document.querySelector('#offline-progress-label').innerText.startsWith('Hotovo')"
            )
            assert "Pole Chlum" in page.locator("#offline-regions-list").inner_text()
            cached_num = page.evaluate(
                "async () => (await (await caches.open('lovec-vltavinu-tiles-v1')).keys()).length"
            )
            assert cached_num > 0
            page.locator("#offline-modal button[data-action='close-modals']").click()

            # 5. Přidání nálezu s fotkou do IndexedDB + automatická nejbližší lokalita + Lightbox
            page.locator("#btn-add-find").click()
            page.locator("#add-modal.open").wait_for(state="visible")
            page.fill("#find-name", "Ježek Chlum & <test>")
            page.fill("#find-weight", "14.85")
            page.fill("#find-shape", "Kapka")
            page.fill("#find-note", "Krásně omytý kus po dešti & slunci")
            page.set_input_files("#find-photo", str(tmp_img))
            page.wait_for_function("() => document.querySelectorAll('#find-photos-list img').length >= 1")
            page.locator("#btn-save-find").click()
            page.locator("#unsaved-changes-badge").wait_for(state="visible")
            assert not page.locator("#backup-prompt-modal.open").is_visible()

            # Ověření v Zápisníku: nejbližší lokalita, filtrování, Lightbox, Výpravy a Statistiky
            page.locator("#nav-logbook").click()
            page.wait_for_function(
                "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }"
            )
            assert "Chlum - Sever" in page.locator("#logbook-list").inner_text()
            maybe_screenshot(page, "04_logbook_finds_v3")

            # Otevření Fullscreen Lightboxu a přiblížení 2x
            page.locator("[data-find-action='lightbox']").first.click()
            page.locator("#lightbox-modal.open").wait_for(state="visible")
            assert "Ježek Chlum" in page.locator("#lightbox-title").inner_text()
            page.locator("#btn-lightbox-zoom").click()
            assert page.locator("#lightbox-img").evaluate("el => el.classList.contains('zoomed')")
            page.keyboard.press("Escape")
            assert not page.locator("#lightbox-modal.open").is_visible()

            # Podzáložka Výpravy
            page.locator("#subtab-tracks").click()
            assert "Výprava – Chlum - Sever" in page.locator("#tracks-list").inner_text()

            # Podzáložka Statistiky (v tmavém režimu)
            page.locator("#nav-home").click()
            page.locator("#theme-toggle-btn").click()  # system -> light
            page.locator("#theme-toggle-btn").click()  # light -> dark
            assert page.evaluate("() => document.documentElement.classList.contains('dark')")

            page.locator("#nav-logbook").click()
            page.locator("#subtab-stats").click()
            stats_txt = page.locator("#stats-container").text_content()
            assert "Rekordní vltavín sbírky" in stats_txt
            assert "14.85 g" in stats_txt
            maybe_screenshot(page, "05_stats_dark")
            page.locator("#subtab-finds").click()

            # 6. Tmavý režim & Layer Sheet: OSM/TOPO invertováno, Ortofoto/DMR5G/Satelit/GIS překryvy NEINVERTOVÁNY
            page.locator("#nav-map").click()
            assert page.locator("#layer-badge").inner_text() == "OSM"
            osm_filter = page.evaluate("() => getComputedStyle(document.querySelector('.osm-tiles')).filter")
            assert "invert" in osm_filter

            page.locator("#btn-layers").click()
            page.locator("#layer-sheet-modal.open").wait_for(state="visible")

            page.locator("#layer-sheet-modal input[name='layer-base'][value='ortofoto']").check()
            assert page.locator("#layer-badge").inner_text() == "ORTO"
            orto_filter = page.evaluate("() => getComputedStyle(document.querySelector('.leaflet-layer')).filter")
            assert orto_filter == "none", f"Ortofoto nesmí být invertované: {orto_filter}"

            page.locator("#layer-sheet-modal input[name='layer-base'][value='dmr5g']").check()
            assert page.locator("#layer-badge").inner_text() == "DMR"
            dmr_filter = page.evaluate("() => getComputedStyle(document.querySelector('.leaflet-layer')).filter")
            assert dmr_filter == "none", f"DMR 5G nesmí být invertované: {dmr_filter}"

            page.locator("#layer-sheet-modal input[data-layer-overlay='geology']").check()
            page.locator("#layer-sheet-modal input[data-layer-overlay='protected']").check()

            page.locator("#layer-sheet-modal input[name='layer-base'][value='sat']").check()
            assert page.locator("#layer-badge").inner_text() == "SAT"
            sat_filter = page.evaluate("() => getComputedStyle(document.querySelector('.leaflet-layer')).filter")
            assert sat_filter == "none", f"Satelit nesmí být invertovaný: {sat_filter}"

            page.locator("#layer-sheet-modal input[name='layer-base'][value='topo']").check()
            assert page.locator("#layer-badge").inner_text() == "TOPO"

            page.locator("#layer-sheet-modal").get_by_role("radio", name="Státní mapa ČR (ZTM)").check()
            assert page.locator("#layer-badge").inner_text() == "ZTM"
            ztm_filter = page.evaluate("() => getComputedStyle(document.querySelector('.leaflet-layer')).filter")
            assert ztm_filter == "none", f"ZTM nesmí být invertované: {ztm_filter}"
            page.locator("#layer-sheet-modal").get_by_role("radio", name="Základní (OSM)").check()
            assert page.locator("#layer-badge").inner_text() == "OSM"

            page.locator("#layer-sheet-modal input[data-layer-overlay='geology']").uncheck()
            page.locator("#layer-sheet-modal input[data-layer-overlay='protected']").uncheck()
            page.locator("#layer-sheet-modal button[data-action='close-modals']").first.click()

            # Ověření aktualizované nápovědy a rozbalení shluku kliknutím + klávesou '+'
            page.locator("#nav-home").click()
            page.locator("#btn-open-help").click()
            page.locator("#help-modal.open").wait_for(state="visible")
            assert "6 mapových podkladů" in page.locator("#help-modal").inner_text()
            page.locator("#help-modal button[data-action='close-modals']").first.click()
            page.locator("#nav-map").click()

            page.locator("#map").focus()
            for _ in range(7):
                page.keyboard.press("Minus")
                page.wait_for_timeout(280)
            page.wait_for_function("() => document.querySelectorAll('.marker-cluster').length > 0")
            page.locator(".marker-cluster").first.click()
            page.keyboard.press("Equal")
            page.wait_for_function("() => document.querySelectorAll('.marker-cluster').length === 0")

            # Vypnutí GPS
            prev_clear = page.evaluate("() => window.__gpsMock.clearCalls")
            page.locator("#btn-stop-gps").click()
            assert page.evaluate("() => window.__gpsMock.clearCalls") == prev_clear + 1

            # 7. Databáze: řazení Nejbližší + editace lokality se zachováním rizik & AOPK varování
            page.locator("#nav-list").click()
            page.locator("[data-sort='nearest']").click()
            dists = page.evaluate(
                "() => [...document.querySelectorAll('[data-site-dist]')].slice(0, 12).map(el => Number(el.dataset.siteDist))"
            )
            assert dists == sorted(dists)

            page.fill("#list-search-input", "Čertova")
            page.locator("#sites-list-container [data-site-index]").first.click()
            page.locator("#site-aopk-box").wait_for(state="visible")
            assert "NPR" in page.locator("#site-aopk-box").inner_text()
            assert "NPR Zákaz!" in page.locator("#modal-risks").inner_text()
            page.locator("#btn-edit-site").click()
            page.fill("#site-short", "Upraveno v4")
            page.locator("#btn-save-site").click()
            page.locator("#unsaved-changes-badge").wait_for(state="visible")
            assert not page.locator("#backup-prompt-modal.open").is_visible()

            # 8. Export GPX (obsahuje <wpt> i <trk>) + XSS a migrace
            page.locator("#nav-logbook").click()
            with page.expect_download() as dl_gpx:
                page.locator("#btn-export-gpx").click()
            gpx_xml = Path(dl_gpx.value.path()).read_text("utf-8")
            root = ET.fromstring(gpx_xml)
            assert root.tag.endswith("gpx")
            assert "<wpt " in gpx_xml and "<trk>" in gpx_xml and "<trkpt " in gpx_xml

            # 9. Skutečný offline reload přes Service Worker v6
            page.evaluate("async () => { await navigator.serviceWorker.ready; }")
            page.reload(wait_until="networkidle")
            assert page.evaluate("() => Boolean(navigator.serviceWorker.controller)")

            context.set_offline(True)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("() => document.querySelector('#total-finds-home').innerText === '1'")

            body_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
            assert body_bg == "rgb(17, 24, 39)", f"Offline CSS v dark modu neaplikováno: {body_bg}"

            # Offline otevření detailu lokality -> čistý Offline fallback počasí/geologie & offline AOPK z gzipu bez chyby v konzoli
            page.locator("#nav-list").click()
            page.locator("#sites-list-container [data-site-index]").first.click()
            page.wait_for_function("() => document.querySelector('#weather-badge').textContent === 'Offline'")
            page.wait_for_function("() => document.querySelector('#site-geology-badge').textContent === 'Offline'")
            page.locator("#site-modal button[data-action='close-modals']").click()

            # Offline načtení fotky z IndexedDB a lokálních fontů
            offline_fonts = page.evaluate("""async () => {
                await document.fonts.ready;
                return [...document.fonts]
                    .filter(f => f.status === 'loaded')
                    .map(f => f.family.replace(/['"]/g, ''));
            }""")
            assert "Inter" in offline_fonts and "Rajdhani" in offline_fonts, f"Offline lokální fonty selhaly: {offline_fonts}"

            page.locator("#nav-logbook").click()
            page.wait_for_function(
                "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }"
            )

            assert font_cdn_requests == [], f"Neočekávané požadavky na externí fonty: {font_cdn_requests}"
            assert not page_errors, f"Neočekávané page errors: {page_errors}"
            assert not console_errors, f"Neočekávané console errors: {console_errors}"
            assert not console_warnings, f"Neočekávané console warnings: {console_warnings}"
            print("VŠECHNY E2E TESTY v3 PROŠLY (0 console errors, 0 warnings, lokální fonty, stopař, počasí, offline dlaždice & SW OK)!")
            browser.close()
    finally:
        tmp_img.unlink(missing_ok=True)
        server.shutdown()


if __name__ == "__main__":
    run_tests()

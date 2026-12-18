"""Tier 2 — Area A1: Czech GIS Maps, Overlays, Layer Sheet & Clustering Edge Cases (5 tests)."""

from __future__ import annotations

import re
from urllib.parse import urlsplit

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A1"

_ZXY_RE = re.compile(r"/(?:tile|GoogleMapsCompatible|default028mm)/(\d+)/(\d+)/(\d+)")
_WMTS_ZXY_RE = re.compile(r"/(\d+)/(\d+)/(\d+)(?:\.[a-zA-Z]+)?$")


def _extract_zoom_from_url(url: str) -> int | None:
    path = urlsplit(url).path
    m = _ZXY_RE.search(path) or _WMTS_ZXY_RE.search(path)
    return int(m.group(1)) if m else None


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


def _open_map(session: TestSession) -> Page:
    page = _open_app_clean(session)
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    return page


def _open_site_from_database(page: Page, query_text: str):
    locators.nav_button(page, "Databáze").click()
    search_input = page.locator("#list-search-input")
    expect(search_input).to_be_visible()
    search_input.fill(query_text)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    return modal


def _close_layer_sheet_if_open(page: Page) -> None:
    sheet = locators.layer_sheet_modal(page)
    if sheet.count() > 0 and sheet.is_visible():
        close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
        if close_btn.count() > 0:
            close_btn.first.click()
        else:
            page.keyboard.press("Escape")
        expect(sheet).to_be_hidden()


@test_case(
    area=AREA,
    tier=2,
    items=(3,),
    description="ČGS /identify HTTP 200 error 499 payload fails gracefully without exposing raw errors and recovers on normal response.",
)
def test_t2_a1_geology_identify_499_error_resilience(session: TestSession) -> None:
    session.router.geology_mode = "error_499"
    page = _open_map(session)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    sheet.get_by_role("checkbox", name=re.compile(r"Geologi", re.I)).check()
    _close_layer_sheet_if_open(page)

    modal = _open_site_from_database(page, "Besednice - Ježkovna")
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    page.wait_for_timeout(300)

    assert session.router.count_urls_matching("mapy.geology.cz") >= 2, (
        "Expected ČGS geology tile + /identify requests during site inspection"
    )
    modal_text = modal.inner_text()
    for forbidden in ("Token Required", "499", "undefined", "NaN"):
        assert forbidden not in modal_text, f"Forbidden raw error token {forbidden!r} leaked in UI: {modal_text}"
    assert modal.locator("#val-sediment").inner_text().strip() != ""
    modal.locator("button[data-action='close-modals']").first.click()
    expect(modal).to_be_hidden()

    # Subsequent lookup recovers cleanly when ČGS /identify succeeds again
    session.router.geology_mode = "normal"
    chlum_modal = _open_site_from_database(page, "Chlum - Sever")
    page.wait_for_function(
        "() => (document.querySelector('#site-modal')?.innerText || '').toLowerCase().includes('granit')"
    )
    assert "moldanubik" in chlum_modal.inner_text().lower()


@test_case(
    area=AREA,
    tier=2,
    items=(1,),
    description="ČÚZK Ortofoto clamps map zoom to valid bounds [6..20] so 404 out-of-range tiles are never requested.",
)
def test_t2_a1_ortofoto_zoom_bounds_404_clamp(session: TestSession) -> None:
    page = _open_map(session)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    ortofoto_radio = sheet.get_by_role("radio", name=re.compile(r"Ortofoto", re.I))
    ortofoto_radio.check()
    expect(ortofoto_radio).to_be_checked()
    _close_layer_sheet_if_open(page)

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('ORTOFOTO_WM') && img.complete && img.naturalWidth > 0)"
    )

    # Attempt to zoom out below minZoom=6 (from z=9 down to z<=5)
    page.locator("#map").focus()
    for _ in range(6):
        page.keyboard.press("-")
        page.wait_for_timeout(120)
    page.wait_for_timeout(300)

    # Jump to Chlum (z=16) and attempt to zoom in past maxZoom=20
    modal = _open_site_from_database(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    page.locator("#map").focus()
    for _ in range(6):
        page.keyboard.press("+")
        page.wait_for_timeout(120)

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('ORTOFOTO_WM') && img.complete && img.naturalWidth > 0)"
    )
    page.wait_for_timeout(300)

    ortofoto_reqs = [r for r in session.router.matched_requests if "ORTOFOTO_WM" in r["url"]]
    assert len(ortofoto_reqs) > 0
    for req in ortofoto_reqs:
        assert req["status"] != 404, f"Ortofoto requested out-of-bounds 404 tile: {req}"
        z = _extract_zoom_from_url(req["url"])
        if z is not None:
            assert 6 <= z <= 20, f"Ortofoto zoom {z} escaped [6..20] clamp: {req['url']}"


@test_case(
    area=AREA,
    tier=2,
    items=(5,),
    description="Katastr overlay avoids HEAD requests (HTTP 405) and never triggers <=z16 HTML placeholder tiles.",
)
def test_t2_a1_katastr_head_request_avoidance(session: TestSession) -> None:
    page = _open_map(session)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    katastr_cb = sheet.get_by_role("checkbox", name=re.compile(r"Katastr", re.I))
    katastr_cb.check()
    expect(katastr_cb).to_be_checked()
    _close_layer_sheet_if_open(page)

    page.wait_for_timeout(300)
    assert session.router.count_urls_matching("services.cuzk.gov.cz") == 0

    modal = _open_site_from_database(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    page.locator("#map").focus()
    for _ in range(3):
        page.keyboard.press("+")
        page.wait_for_timeout(120)

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('services.cuzk.gov.cz') && img.complete && img.naturalWidth > 0)"
    )

    cuzk_reqs = [r for r in session.router.matched_requests if "services.cuzk.gov.cz" in r["url"]]
    assert len(cuzk_reqs) >= 1
    for req in cuzk_reqs:
        assert req["method"].upper() != "HEAD", f"Forbidden HEAD request to ČÚZK Katastr: {req}"
        assert req["status"] == 200, f"Unexpected non-200 status for ČÚZK Katastr: {req}"
        if "local-km-wmts-google" in req["url"]:
            z = _extract_zoom_from_url(req["url"])
            assert z is not None and z >= 17, f"Katastr WMTS requested below z=17 HTML cutoff: {req['url']}"


@test_case(
    area=AREA,
    tier=2,
    items=(7,),
    description="Marker clustering updates dynamically with #map-search query and Home region-to-map filter.",
)
def test_t2_a1_cluster_updates_with_region_and_search_filter(session: TestSession) -> None:
    page = _open_map(session)

    page.wait_for_function(
        "() => document.querySelectorAll('#map .marker-cluster, #map [data-cluster]').length > 0"
    )
    initial_clusters = page.locator("#map .marker-cluster, #map [data-cluster]").count()
    assert initial_clusters >= 1

    # Search for distant Moravian site "Dukovany" -> map centers/zooms or filters clusters cleanly
    page.locator("#map-search").fill("Dukovany")
    page.wait_for_function(
        "() => (document.querySelector('#radar-text')?.innerText || '').includes('Dukovany')"
    )
    page.wait_for_timeout(250)

    filtered_state = page.evaluate(
        """() => {
            const paths = [...document.querySelectorAll('#map svg path.leaflet-interactive')];
            const visibleMarkers = paths.filter(p => {
                const strokeAttr = p.getAttribute('stroke-opacity');
                const fillAttr = p.getAttribute('fill-opacity');
                const strokeOp = strokeAttr !== null ? parseFloat(strokeAttr) : 1;
                const fillOp = fillAttr !== null ? parseFloat(fillAttr) : 1;
                return strokeOp >= 0.8 || fillOp >= 0.8;
            });
            const clusters = document.querySelectorAll('#map .marker-cluster, #map [data-cluster]').length;
            return { fullCount: visibleMarkers.length, totalPaths: paths.length, clusters };
        }"""
    )
    assert filtered_state["fullCount"] >= 1 and filtered_state["fullCount"] <= 10, (
        f"Expected matching Dukovany marker(s) rendered & highlighted after #map-search filter: {filtered_state}"
    )
    assert filtered_state["clusters"] == 0, f"Expected cluster expansion at z>=13 on filtered search: {filtered_state}"

    # Clear search -> clusters recompute cleanly at overview zoom
    page.locator("#map-search").fill("")

    # Region navigation from Domů ("Morava" -> "Přejít na mapu oblasti") updates map bounds & markers cleanly
    locators.nav_button(page, "Domů").click()
    page.locator("#page-home [data-region='moravia']").click()
    reg_modal = locators.open_dialog(page)
    expect(reg_modal).to_be_visible()
    reg_modal.locator("#btn-region-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(350)

    morava_radar = page.locator("#radar-text").inner_text()
    assert re.search(r"Dukovany|Slavice|Třebíč|Hrotovice|Mohelno|Skryje|Krahulov|Biskoupky|Čermákovice", morava_radar, re.I), (
        f"Expected Morava region fitBounds to focus Morava localities on radar, got {morava_radar!r}"
    )
    assert page.locator("#map .marker-cluster, #map [data-cluster], #map svg path.leaflet-interactive").count() >= 1


@test_case(
    area=AREA,
    tier=2,
    items=(4,),
    description="Offline bundled assets/data/aopk-protected.json.gz triggers site & live GPS AOPK warnings with zero network.",
)
def test_t2_a1_aopk_offline_gzip_bundle_without_network(session: TestSession) -> None:
    page = _open_app_clean(session)
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
        )
        session.dismiss_startup_if_open()
        sw_info = session.wait_for_sw_ready()
    assert sw_info.get("hasController") is True

    all_caches = session.read_cache_keys()
    assert isinstance(all_caches, dict)
    shell_urls = [u for name, urls in all_caches.items() if "tiles" not in name for u in urls]
    assert any(u.endswith("/assets/data/aopk-protected.json.gz") for u in shell_urls), (
        f"Expected aopk-protected.json.gz precached in SW SHELL: {shell_urls}"
    )

    session.router.matched_requests.clear()
    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    # 1. Site Detail offline AOPK detection
    modal = _open_site_from_database(page, "Čertova Stěna")
    assert "NPR Zákaz!" in modal.locator("#modal-risks").inner_text()
    page.wait_for_function(
        "() => { const txt = document.querySelector('#site-modal')?.innerText || ''; "
        "return txt.includes('Čertova stěna') || /\\bNPR\\b.*AOPK|AOPK.*\\bNPR\\b/i.test(txt); }"
    )
    modal.locator("button[data-action='close-modals']").first.click()
    expect(modal).to_be_hidden()

    # 2. Live GPS entry into Čertova stěna-Luč while completely offline (exclude #radar-panel text)
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()

    session.emit_gps(48.6280, 14.2720, 6.0)
    page.wait_for_function(
        """() => {
            const pageMap = document.querySelector('#page-map');
            const radar = document.querySelector('#radar-panel');
            const mapTxt = pageMap ? pageMap.innerText.replace(radar ? radar.innerText : '', '') : '';
            const toastTxt = document.querySelector('#toast.show')?.innerText || '';
            return /AOPK|chráněn|rezervac|zákaz|\\bNPR\\b|\\bNPP\\b/i.test(mapTxt + ' ' + toastTxt);
        }"""
    )
    assert session.router.count_urls_matching("gis.nature.cz") == 0, (
        "Offline AOPK detection must use bundled gzip dataset with zero gis.nature.cz network calls"
    )

"""Tier 2 — Area A2: Offline Tile Downloads, Named Regions, SW Update & Local Fonts Edge Cases (5 tests)."""

from __future__ import annotations

import re
from pathlib import Path

from playwright.sync_api import Locator, Page, Route, expect

from tests.e2e_comprehensive.fixtures import gis_mocks
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A2"


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


def _go_to_site_on_map(page: Page, site_name: str = "Chlum - Sever") -> None:
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill(site_name)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')].some(i => i.complete && i.naturalWidth > 0)"
    )


def _select_quality_preset(modal: Locator, label_pattern: str) -> None:
    pat = re.compile(label_pattern, re.I)
    radio = modal.get_by_role("radio", name=pat)
    if radio.count() > 0:
        radio.first.check()
        return
    btn = modal.get_by_role("button", name=pat)
    if btn.count() > 0:
        btn.first.click()
        return
    select = modal.locator("select").filter(has=modal.page.locator("option", has_text=pat))
    if select.count() > 0:
        opts = select.first.locator("option")
        for idx in range(opts.count()):
            if pat.search(opts.nth(idx).inner_text()):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    select.first.select_option(val)
                    return
    raise AssertionError(f"Offline quality preset matching {label_pattern!r} not found in #offline-modal")


def _parse_tile_count(text: str) -> int:
    m = re.search(r"(\d+)", text)
    assert m is not None, f"Expected tile count in text: {text!r}"
    return int(m.group(1))


@test_case(
    area=AREA,
    tier=2,
    items=(5, 8),
    description="Offline download skips offlineSupported=false LPIS cleanly and uses no-cors for cors=false layers with 0 CORS errors.",
)
def test_t2_a2_cors_false_and_lpis_offline_exclusion(session: TestSession) -> None:
    page = _open_app_clean(session)
    _go_to_site_on_map(page, "Chlum - Sever")

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()

    # Select TOPO (OpenTopoMap, cors=false in typical setups) and enable online-only LPIS overlay
    topo_radio = sheet.get_by_role("radio", name=re.compile(r"Vrstevnice|TOPO", re.I))
    topo_radio.check()
    lpis_cb = sheet.get_by_role("checkbox", name=re.compile(r"LPIS|půdn", re.I))
    lpis_cb.check()

    close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
    if close_btn.count() > 0:
        close_btn.first.click()
    else:
        page.keyboard.press("Escape")
    expect(sheet).to_be_hidden()

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('mze.gov.cz') && img.complete && img.naturalWidth > 0)"
    )

    locators.offline_tiles_button(page).click()
    modal = locators.offline_modal(page)
    expect(modal).to_be_visible()

    # LPIS must not be downloadable offline (either excluded or clearly disabled/marked online-only)
    lpis_dl_cb = modal.get_by_role("checkbox", name=re.compile(r"LPIS|půdn", re.I))
    if lpis_dl_cb.count() > 0:
        assert not lpis_dl_cb.first.is_enabled(), "LPIS offlineSupported=false checkbox must be disabled"

    session.router.matched_requests.clear()
    _select_quality_preset(modal, r"Přehled")
    modal.locator("#btn-download-tiles").click()
    page.wait_for_function(
        "() => (document.querySelector('#offline-progress-label')?.innerText || '').startsWith('Hotovo')"
    )

    # Zero LPIS requests during offline download, and zero LPIS URLs stored in tile CacheStorage
    assert session.router.count_urls_matching("mze.gov.cz") == 0, (
        "Offline downloader must skip offlineSupported=false LPIS layer"
    )
    cached_urls = session.read_cache_keys("lovec-vltavinu-tiles-v1")
    assert isinstance(cached_urls, list) and len(cached_urls) > 0
    assert not any("mze.gov.cz" in u for u in cached_urls)
    assert session.console_errors == [] and session.console_warnings == []


@test_case(
    area=AREA,
    tier=2,
    items=(8,),
    description="Partial HTTP 503 tile failures complete cleanly, report saved vs failed counts, and cache successful tiles.",
)
def test_t2_a2_partial_tile_failure_progress_reporting(session: TestSession) -> None:
    session.ignore_console_error("status of 503")
    page = _open_app_clean(session)
    _go_to_site_on_map(page, "Chlum - Sever")

    locators.offline_tiles_button(page).click()
    modal = locators.offline_modal(page)
    expect(modal).to_be_visible()
    _select_quality_preset(modal, r"Standard")
    planned_count = _parse_tile_count(modal.locator("#offline-plan-count").inner_text())
    assert planned_count >= 2, f"Expected >= 2 planned tiles for partial failure test, got {planned_count}"

    # Inject deterministic alternating 503 failures for half of tile requests
    counter = {"n": 0}

    def _partial_fail(route: Route) -> None:
        counter["n"] += 1
        if counter["n"] % 2 == 1:
            route.fulfill(
                status=503,
                headers={"Access-Control-Allow-Origin": "*", "Content-Type": "text/plain"},
                body=b"Simulated partial 503",
            )
        else:
            route.fulfill(
                status=200,
                headers={"Access-Control-Allow-Origin": "*", "Content-Type": "image/png"},
                body=gis_mocks.PNG_256_OSM,
            )

    session.router.add_custom_handler(
        lambda url, _method: "tile.openstreetmap.org" in url,
        _partial_fail,
    )

    modal.locator("#btn-download-tiles").click()
    page.wait_for_function(
        "() => (document.querySelector('#offline-progress-label')?.innerText || '').startsWith('Hotovo')"
    )

    expect(modal.locator("#btn-download-tiles")).to_be_enabled()
    expect(modal.locator("#offline-progress-pct")).to_have_text(re.compile(r"100\s*%"))

    label_text = modal.locator("#offline-progress-label").inner_text()
    assert re.search(r"uloženo", label_text, re.I), f"Missing saved summary in progress label: {label_text!r}"
    assert re.search(r"chyb|selh|nedostup", label_text, re.I), (
        f"Partial failure label must report failed tile count: {label_text!r}"
    )

    cached_urls = session.read_cache_keys("lovec-vltavinu-tiles-v1")
    assert isinstance(cached_urls, list)
    assert 0 < len(cached_urls) < planned_count, (
        f"Expected partial cache (0 < {len(cached_urls)} < {planned_count})"
    )


@test_case(
    area=AREA,
    tier=2,
    items=(8,),
    description="Deleting an individual named offline region removes it from IDB without deleting others; Clear Cache wipes all.",
)
def test_t2_a2_delete_named_offline_region_and_clear_cache(session: TestSession) -> None:
    page = _open_app_clean(session)

    for site_name, region_name in (("Chlum - Sever", "Oblast Alfa"), ("Vrábče - Nová Hospoda", "Oblast Beta")):
        _go_to_site_on_map(page, site_name)
        locators.offline_tiles_button(page).click()
        modal = locators.offline_modal(page)
        expect(modal).to_be_visible()
        _select_quality_preset(modal, r"Přehled")

        name_input = modal.get_by_label(re.compile(r"Název", re.I))
        if name_input.count() == 0:
            name_input = modal.get_by_placeholder(re.compile(r"Název|oblast", re.I))
        expect(name_input.first).to_be_visible()
        name_input.first.fill(region_name)

        modal.locator("#btn-download-tiles").click()
        page.wait_for_function(
            "() => (document.querySelector('#offline-progress-label')?.innerText || '').startsWith('Hotovo')"
        )
        expect(modal).to_contain_text(region_name)
        modal.locator("button[data-action='close-modals']").first.click()
        expect(modal).to_be_hidden()

    assert len(session.read_idb_store("offlineRegions")) == 2

    locators.offline_tiles_button(page).click()
    modal = locators.offline_modal(page)
    expect(modal).to_be_visible()

    alfa_row = modal.locator("li, tr, div").filter(has_text="Oblast Alfa").filter(
        has=page.get_by_role("button", name=re.compile(r"Smazat|Odstranit|Odebrat", re.I))
    ).last
    expect(alfa_row).to_be_visible()
    alfa_row.get_by_role("button", name=re.compile(r"Smazat|Odstranit|Odebrat", re.I)).first.click()

    page.wait_for_timeout(150)
    confirm_dlg = locators.app_dialog_modal(page)
    if confirm_dlg.count() > 0 and confirm_dlg.is_visible():
        confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
        expect(confirm_dlg).to_be_hidden()

    expect(modal).not_to_contain_text("Oblast Alfa")
    expect(modal).to_contain_text("Oblast Beta")
    regions_after_del = session.read_idb_store("offlineRegions")
    assert [r.get("name") for r in regions_after_del] == ["Oblast Beta"]

    # Clear entire tile cache
    modal.locator("#btn-clear-tiles").click()
    page.wait_for_timeout(150)
    confirm_dlg = locators.app_dialog_modal(page)
    if confirm_dlg.count() > 0 and confirm_dlg.is_visible():
        confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
        expect(confirm_dlg).to_be_hidden()

    expect(modal.locator("#offline-cached-count")).to_have_text(re.compile(r"^0\s*dlaždic", re.I))
    assert session.read_cache_keys("lovec-vltavinu-tiles-v1") == []
    assert session.read_idb_store("offlineRegions") == []


@test_case(
    area=AREA,
    tier=2,
    items=(36,),
    description="Dismissing #sw-update-banner hides banner and keeps existing SW controller active without forced reload.",
)
def test_t2_a2_sw_update_dismiss_keeps_old_controller_until_accepted(session: TestSession) -> None:
    assert session.server is not None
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

    orig_sw = Path(session.server.root_dir / "sw.js").read_text(encoding="utf-8")
    cache_match = re.search(r"const CACHE\s*=\s*['\"]([^'\"]+)['\"]", orig_sw)
    assert cache_match is not None, "Could not find CACHE constant in sw.js"
    old_cache_name = cache_match.group(1)
    new_cache_name = "lovec-vltavinu-v99-dismiss-test"
    updated_sw = re.sub(r"const CACHE\s*=\s*['\"][^'\"]+['\"]", f"const CACHE = '{new_cache_name}'", orig_sw, count=1)
    assert updated_sw != orig_sw
    session.server.set_sw_override(updated_sw)

    page.evaluate("() => { window.__noForcedReload = true; }")
    page.evaluate(
        """async () => {
            const reg = await navigator.serviceWorker.getRegistration();
            if (!reg) throw new Error('Missing SW registration');
            await reg.update();
        }"""
    )

    banner = locators.sw_update_banner(page)
    expect(banner).to_be_visible()

    dismiss_btn = banner.locator("#btn-sw-dismiss")
    if dismiss_btn.count() == 0:
        dismiss_btn = banner.get_by_role("button", name=re.compile(r"Později|Zavřít|Skrýt|Ne", re.I))
    expect(dismiss_btn.first).to_be_visible()
    dismiss_btn.first.click()
    expect(banner).to_be_hidden()

    page.wait_for_timeout(400)
    assert page.evaluate("() => window.__noForcedReload") is True, "Dismissing SW banner must not reload page"

    sw_state = page.evaluate(
        """async () => {
            const reg = await navigator.serviceWorker.getRegistration();
            const keys = await caches.keys();
            return {
                hasWaiting: Boolean(reg && reg.waiting),
                hasController: Boolean(navigator.serviceWorker.controller),
                cacheKeys: keys
            };
        }"""
    )
    assert sw_state["hasController"] is True
    assert sw_state["hasWaiting"] is True, f"Updated SW must stay waiting after dismiss: {sw_state}"
    assert old_cache_name in sw_state["cacheKeys"] and any(
        k != new_cache_name and "tiles" not in k for k in sw_state["cacheKeys"]
    )

    # User continues working safely without interruption
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Nález před aktualizací SW")
    dlg.locator("#find-weight").fill("5.5")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()
    assert page.evaluate("() => window.__noForcedReload") is True


@test_case(
    area=AREA,
    tier=2,
    items=(36, 37, 41),
    subpath=True,
    description="GitHub Pages /lovec-vltavinu/ subpath reloads fully offline via Service Worker with local fonts & data.",
)
def test_t2_a2_subpath_offline_reload_via_service_worker(session: TestSession) -> None:
    page = _open_app_clean(session)
    assert "/lovec-vltavinu/" in page.url

    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
        )
        session.dismiss_startup_if_open()
        sw_info = session.wait_for_sw_ready()
    assert sw_info.get("hasController") is True
    assert str(sw_info.get("scope", "")).endswith("/lovec-vltavinu/")

    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_function(
        "() => { const imgs = [...document.querySelectorAll('#map img.leaflet-tile')]; "
        "return imgs.length > 0 && imgs.every(i => i.complete && i.naturalWidth > 0); }"
    )

    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Subpath offline nález")
    dlg.locator("#find-weight").fill("8.8")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    # Wait for all network requests (tiles, etc.) to settle before going offline
    page.wait_for_load_state("networkidle")
    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    assert "/lovec-vltavinu/" in page.url
    assert page.evaluate("() => Boolean(navigator.serviceWorker.controller)") is True
    expect(page.locator("#total-finds-home")).to_have_text("1")

    offline_fonts = page.evaluate(
        """async () => {
            await document.fonts.ready;
            return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/['"]/g, ''));
        }"""
    )
    assert "Inter" in offline_fonts and "Rajdhani" in offline_fonts
    assert session.router.font_cdn_requests == []

    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#db-total-count")).to_have_text("199")
    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).to_contain_text("Subpath offline nález")

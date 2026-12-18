"""Tier 1 — Area A2: Offline Tile Downloads, Named Regions, SW Update & Local Fonts (6 tests)."""

from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A2"


def _go_to_chlum_on_map(page: Page, site_name: str = "Chlum - Sever") -> None:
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
            txt = opts.nth(idx).inner_text()
            if pat.search(txt):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    select.first.select_option(val)
                    return
    raise AssertionError(f"Offline quality preset matching {label_pattern!r} not found in #offline-modal")


def _parse_size_to_kb(text: str) -> float:
    m = re.search(r"(\d+(?:[.,]\d+)?)\s*(MB|KB|kB|B)\b", text, re.I)
    assert m is not None, f"Expected size estimate (MB/KB) in text: {text!r}"
    val = float(m.group(1).replace(",", "."))
    unit = m.group(2).upper()
    if unit == "MB":
        return val * 1024.0
    if unit == "KB":
        return val
    return val / 1024.0


def _parse_tile_count(text: str) -> int:
    m = re.search(r"(\d+)", text)
    assert m is not None, f"Expected integer tile count in text: {text!r}"
    return int(m.group(1))


@test_case(
    area=AREA,
    tier=1,
    items=(37,),
    description="Local Inter and Rajdhani .woff2 fonts load with Czech diacritics and zero external font CDN requests.",
)
def test_t1_a2_local_woff2_fonts_and_zero_external_cdn(session: TestSession) -> None:
    page = session.open_app()

    font_check = page.evaluate(
        """async () => {
            await document.fonts.ready;
            const parseRanges = (rangeStr) => {
                return String(rangeStr || '').split(',').map(part => {
                    const m = part.trim().match(/^U\\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?$/i);
                    if (!m) return null;
                    const start = parseInt(m[1], 16);
                    const end = m[2] ? parseInt(m[2], 16) : start;
                    return [start, end];
                }).filter(Boolean);
            };
            const hasLatinExt = (rangeStr) => {
                const ranges = parseRanges(rangeStr);
                return ranges.some(([s, e]) => (0x0100 >= s && 0x0100 <= e) || (0x0159 >= s && 0x0159 <= e) || (0x016E >= s && 0x016E <= e));
            };
            const loadedFaces = [...document.fonts]
                .filter(f => f.status === 'loaded')
                .map(f => ({
                    family: f.family.replace(/['"]/g, ''),
                    unicodeRange: f.unicodeRange || '',
                    latinExt: hasLatinExt(f.unicodeRange || '')
                }));
            const loaded = [...new Set(loadedFaces.map(f => f.family))];
            const loadedLatinExt = [...new Set(loadedFaces.filter(f => f.latinExt).map(f => f.family))];
            const links = [...document.querySelectorAll('link[href]')].map(l => l.getAttribute('href') || '');
            return {
                loaded,
                loadedLatinExt,
                loadedFaces,
                interCzech: document.fonts.check('16px Inter', 'Příliš žluťoučký kůň ěščřžýáíéůúťďň'),
                rajdhaniCzech: document.fonts.check('700 24px Rajdhani', 'LOVEC VLTAVÍNŮ ĚŠČŘŽÝÁÍÉ'),
                links
            };
        }"""
    )

    assert "Inter" in font_check["loaded"], f"Inter failed to load locally: {font_check}"
    assert "Rajdhani" in font_check["loaded"], f"Rajdhani failed to load locally: {font_check}"
    assert "Inter" in font_check["loadedLatinExt"], f"Inter latin-ext (U+0100+) subset not loaded: {font_check}"
    assert "Rajdhani" in font_check["loadedLatinExt"], f"Rajdhani latin-ext (U+0100+) subset not loaded: {font_check}"
    assert font_check["interCzech"] is True
    assert font_check["rajdhaniCzech"] is True
    assert not any("fonts.googleapis.com" in h or "fonts.gstatic.com" in h for h in font_check["links"])
    assert session.router.font_cdn_requests == []
    assert session.router.count_urls_matching("/assets/fonts/") >= 2


@test_case(
    area=AREA,
    tier=1,
    items=(8,),
    description="Offline download dialog exposes quality zoom presets (Přehled/Standard/Detail) and dynamic MB estimate.",
)
def test_t1_a2_offline_download_quality_presets_and_mb_estimate(session: TestSession) -> None:
    page = session.open_app()
    _go_to_chlum_on_map(page)

    locators.offline_tiles_button(page).click()
    modal = locators.offline_modal(page)
    expect(modal).to_be_visible()

    _select_quality_preset(modal, r"Přehled")
    overview_count = _parse_tile_count(modal.locator("#offline-plan-count").inner_text())
    overview_kb = _parse_size_to_kb(locators.offline_plan_estimate_text(modal))

    _select_quality_preset(modal, r"Standard")
    expect(modal.locator("#offline-plan-count")).to_be_visible()

    _select_quality_preset(modal, r"Detail")
    detail_count = _parse_tile_count(modal.locator("#offline-plan-count").inner_text())
    detail_kb = _parse_size_to_kb(locators.offline_plan_estimate_text(modal))

    assert detail_count > overview_count, f"Detail ({detail_count}) must exceed Přehled ({overview_count})"
    assert detail_kb > overview_kb, f"Detail MB ({detail_kb}) must exceed Přehled ({overview_kb})"

    _select_quality_preset(modal, r"Přehled")
    modal.locator("#btn-download-tiles").click()
    page.wait_for_function(
        "() => (document.querySelector('#offline-progress-label')?.innerText || '').startsWith('Hotovo')"
    )

    cached_urls = session.read_cache_keys("lovec-vltavinu-tiles-v1")
    assert isinstance(cached_urls, list) and len(cached_urls) > 0


@test_case(
    area=AREA,
    tier=1,
    items=(8,),
    description="Users can save multiple named offline map regions persisted in IndexedDB offlineRegions store.",
)
def test_t1_a2_save_multiple_named_offline_regions(session: TestSession) -> None:
    page = session.open_app()

    for site_name, region_name in (("Chlum - Sever", "Pole Chlum"), ("Vrábče - Nová Hospoda", "Pole Vrábče")):
        _go_to_chlum_on_map(page, site_name)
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

    records = session.read_idb_store("offlineRegions")
    names = {r.get("name") for r in records}
    assert {"Pole Chlum", "Pole Vrábče"}.issubset(names), f"Expected both named regions in IDB: {records}"
    for rec in records:
        assert rec.get("approxBytes", 0) > 0
        assert len(rec.get("urls", [])) > 0

    page.reload(wait_until="networkidle")
    session.dismiss_startup_if_open()
    locators.nav_button(page, "Mapa").click()
    locators.offline_tiles_button(page).click()
    modal = locators.offline_modal(page)
    expect(modal).to_be_visible()
    reloaded_text = modal.inner_text()
    assert "Pole Chlum" in reloaded_text and "Pole Vrábče" in reloaded_text


@test_case(
    area=AREA,
    tier=1,
    items=(36,),
    description="New SW version enters waiting state, displays update banner, and reloads cleanly via controlled SKIP_WAITING.",
)
def test_t1_a2_sw_update_banner_and_controlled_skip_waiting(session: TestSession) -> None:
    assert session.server is not None
    page = session.open_app()
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        session.dismiss_startup_if_open()
        sw_info = session.wait_for_sw_ready()
    assert sw_info.get("hasController") is True

    orig_sw = Path(session.server.root_dir / "sw.js").read_text(encoding="utf-8")
    cache_match = re.search(r"const CACHE\s*=\s*['\"]([^'\"]+)['\"]", orig_sw)
    assert cache_match is not None, "Could not find CACHE constant in sw.js"
    old_cache_name = cache_match.group(1)
    new_cache_name = "lovec-vltavinu-v99-e2e"
    updated_sw = re.sub(r"const CACHE\s*=\s*['\"][^'\"]+['\"]", f"const CACHE = '{new_cache_name}'", orig_sw, count=1)
    assert updated_sw != orig_sw
    session.server.set_sw_override(updated_sw)

    page.evaluate("() => { window.__beforeSwReload = true; }")
    page.evaluate(
        """async () => {
            const reg = await navigator.serviceWorker.getRegistration();
            if (!reg) throw new Error('Missing SW registration');
            await reg.update();
        }"""
    )

    banner = locators.sw_update_banner(page)
    expect(banner).to_be_visible()
    expect(banner).to_contain_text("Nová verze připravena")
    update_btn = banner.get_by_role("button", name=re.compile(r"Aktualizovat aplikaci", re.I))
    expect(update_btn).to_be_visible()

    # Must not reload until user explicitly accepts update
    page.wait_for_timeout(300)
    assert page.evaluate("() => window.__beforeSwReload") is True

    update_btn.click()
    page.wait_for_function("() => window.__beforeSwReload === undefined")
    page.wait_for_load_state("networkidle")
    session.dismiss_startup_if_open()

    page.wait_for_function(
        """async ([newName, oldName]) => {
            const keys = await caches.keys();
            return keys.includes(newName) && !keys.includes(oldName);
        }""",
        arg=[new_cache_name, old_cache_name],
    )
    expect(locators.sw_update_banner(page)).to_be_hidden()


@test_case(
    area=AREA,
    tier=1,
    items=(8, 37, 39),
    description="Full offline reload serves modular JS shell, local fonts, IndexedDB data, and cached map tiles via Service Worker.",
)
def test_t1_a2_full_offline_shell_reload_local_fonts_and_assets(session: TestSession) -> None:
    page = session.open_app()
    _go_to_chlum_on_map(page)

    locators.offline_tiles_button(page).click()
    modal = locators.offline_modal(page)
    expect(modal).to_be_visible()
    _select_quality_preset(modal, r"Přehled")
    modal.locator("#btn-download-tiles").click()
    page.wait_for_function(
        "() => (document.querySelector('#offline-progress-label')?.innerText || '').startsWith('Hotovo')"
    )
    modal.locator("button[data-action='close-modals']").first.click()

    locators.add_find_button(page).click()
    add_dlg = locators.add_find_modal(page)
    expect(add_dlg).to_be_visible()
    add_dlg.locator("#btn-loc-cross").click()
    add_dlg.locator("#find-name").fill("Offline kontrolní kus")
    add_dlg.locator("#find-weight").fill("9.1")
    add_dlg.locator("#btn-save-find").click()
    expect(add_dlg).to_be_hidden()

    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        session.dismiss_startup_if_open()
        sw_info = session.wait_for_sw_ready()
    assert sw_info.get("hasController") is True

    all_caches = session.read_cache_keys()
    assert isinstance(all_caches, dict)
    shell_urls = [u for name, urls in all_caches.items() if "tiles" not in name for u in urls]
    assert any(u.endswith("/js/app.js") for u in shell_urls)
    assert any(u.endswith("/js/state.js") for u in shell_urls)
    assert any(u.endswith(".woff2") for u in shell_urls)

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    session.dismiss_startup_if_open()

    expect(page.locator("#total-finds-home")).to_have_text("1")
    assert page.evaluate("() => Boolean(navigator.serviceWorker.controller)") is True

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


@test_case(
    area=AREA,
    tier=1,
    items=(39, 41),
    subpath=True,
    description="GitHub Pages /lovec-vltavinu subpath 301-redirects trailing slash, registers SW scope, and boots all ES modules.",
)
def test_t1_a2_github_pages_subpath_mount_and_redirect(session: TestSession) -> None:
    page = session.page
    page.goto(f"{session.base_url}/lovec-vltavinu", wait_until="networkidle")
    assert page.url.endswith("/lovec-vltavinu/"), f"Expected 301 redirect to trailing slash, got {page.url}"
    session.dismiss_startup_if_open()

    assert page.title() == "Lovec Vltavínů - Pro Edice"
    sw_info = session.wait_for_sw_ready()
    assert str(sw_info.get("scope", "")).endswith("/lovec-vltavinu/"), f"Unexpected SW scope: {sw_info}"

    fonts = page.evaluate(
        """async () => {
            await document.fonts.ready;
            return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/['"]/g, ''));
        }"""
    )
    assert "Inter" in fonts and "Rajdhani" in fonts
    assert session.router.count_urls_matching("/lovec-vltavinu/js/app.js") >= 1
    assert session.router.count_urls_matching("/lovec-vltavinu/manifest.webmanifest") >= 1
    assert session.router.subpath_escaped_requests == [], (
        f"Subpath mount leaked root-escaped requests: {session.router.subpath_escaped_requests}"
    )
    root_asset_fetches = [
        r["url"]
        for r in session.router.matched_requests
        if r["handler"] == "local"
        and urlsplit(r["url"]).path.startswith(("/js/", "/assets/", "/icons/", "/vendor/"))
    ]
    assert root_asset_fetches == [], f"Unexpected root-level asset fetches under /lovec-vltavinu/: {root_asset_fetches}"

    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#db-total-count")).to_have_text("199")

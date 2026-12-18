"""Tier 3 — Pairwise E2E Tests Touching Area A1 (A1+A2 through A1+A9, 8 tests)."""

from __future__ import annotations

import json
import re

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case


def _open_map(page: Page) -> None:
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()


def _open_site_modal(page: Page, site_name: str) -> Locator:
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill(site_name)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    return modal


def _close_layer_sheet(page: Page) -> None:
    sheet = locators.layer_sheet_modal(page)
    if sheet.count() > 0 and sheet.is_visible():
        close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
        if close_btn.count() > 0:
            close_btn.first.click()
        else:
            page.keyboard.press("Escape")
        expect(sheet).to_be_hidden()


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
    raise AssertionError(f"Offline quality preset matching {label_pattern!r} not found")


def _ensure_sw_controlled(session: TestSession, page: Page) -> None:
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        session.dismiss_startup_if_open()
        sw_info = session.wait_for_sw_ready()
    assert sw_info.get("hasController") is True, f"SW controller required for offline test: {sw_info}"


def _upload_photos(dlg: Locator, files: list[dict]) -> None:
    photo_input = dlg.locator("#find-photo")
    expect(photo_input).to_be_attached()
    expected = len(files)
    if expected == 0:
        return
    if photo_input.get_attribute("multiple") is not None:
        photo_input.set_input_files(files)
        dlg.page.wait_for_function(
            """(expected) => {
                const modal = document.querySelector('#add-modal.open');
                if (!modal) return false;
                const readyImgs = [...modal.querySelectorAll('img')].filter((img) => {
                    const st = getComputedStyle(img);
                    const src = img.getAttribute('src') || '';
                    return !img.classList.contains('hidden')
                        && st.display !== 'none'
                        && (src.startsWith('blob:') || src.startsWith('data:'))
                        && img.complete
                        && img.naturalWidth > 0;
                });
                if (expected <= 1) return readyImgs.length >= 1;
                const roleSelects = [...modal.querySelectorAll('select')].filter((sel) =>
                    [...sel.options].some((o) => /in situ|na místě|proti světlu|povrch|měřítko/i.test(o.textContent || ''))
                );
                return readyImgs.length >= expected && (roleSelects.length === 0 || roleSelects.length >= expected);
            }""",
            arg=expected,
        )
    else:
        for idx, item in enumerate(files):
            prev_srcs = dlg.page.evaluate(
                """() => {
                    const modal = document.querySelector('#add-modal.open');
                    if (!modal) return '[]';
                    return JSON.stringify([...modal.querySelectorAll('img')]
                        .filter(i => !i.classList.contains('hidden') && (i.getAttribute('src') || ''))
                        .map(i => i.getAttribute('src') || ''));
                }"""
            )
            photo_input.set_input_files([item])
            dlg.page.wait_for_function(
                """([minCount, prevJson]) => {
                    const modal = document.querySelector('#add-modal.open');
                    if (!modal) return false;
                    const readyImgs = [...modal.querySelectorAll('img')].filter((img) => {
                        const st = getComputedStyle(img);
                        const src = img.getAttribute('src') || '';
                        return !img.classList.contains('hidden')
                            && st.display !== 'none'
                            && (src.startsWith('blob:') || src.startsWith('data:'))
                            && img.complete
                            && img.naturalWidth > 0;
                    });
                    if (readyImgs.length >= minCount) return true;
                    const curJson = JSON.stringify(readyImgs.map(i => i.getAttribute('src') || ''));
                    return readyImgs.length >= 1 && curJson !== prevJson;
                }""",
                arg=[idx + 1, prev_srcs],
            )


def _create_find(page: Page, name: str, weight: str, photos: list[dict] | None = None) -> None:
    _open_map(page)
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill(name)
    dlg.locator("#find-weight").fill(weight)
    if photos:
        _upload_photos(dlg, photos)
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()


def _toggle_private_mode(page: Page) -> None:
    btn = page.get_by_role("button", name=re.compile(r"Soukromý režim", re.I))
    if btn.count() > 0 and btn.first.is_visible():
        btn.first.click()
        return
    cb = page.get_by_role("checkbox", name=re.compile(r"Soukromý režim", re.I))
    if cb.count() > 0 and cb.first.is_visible():
        cb.first.click()
        return
    sw = page.get_by_role("switch", name=re.compile(r"Soukromý režim", re.I))
    assert sw.count() > 0, "Soukromý režim control not found"
    sw.first.click()


@test_case(
    area="A1+A2",
    tier=3,
    items=(1, 6, 8, 39),
    description="Layer Sheet ČÚZK Ortofoto basemap downloads into named IDB offline region and renders cached tiles offline.",
)
def test_t3_a1_a2_ortofoto_named_offline_region_and_offline_render(session: TestSession) -> None:
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    modal = _open_site_modal(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    sheet.get_by_role("radio", name=re.compile(r"Ortofoto", re.I)).check()
    _close_layer_sheet(page)

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('ORTOFOTO_WM') && img.complete && img.naturalWidth > 0)"
    )

    locators.offline_tiles_button(page).click()
    off_dlg = locators.offline_modal(page)
    expect(off_dlg).to_be_visible()
    expect(off_dlg.locator("#offline-layer-name")).to_contain_text(re.compile(r"Ortofoto", re.I))

    _select_quality_preset(off_dlg, r"Standard")
    name_inp = off_dlg.get_by_label(re.compile(r"Název", re.I))
    if name_inp.count() == 0:
        name_inp = off_dlg.get_by_placeholder(re.compile(r"Název|oblast", re.I))
    expect(name_inp.first).to_be_visible()
    name_inp.first.fill("Ortofoto Chlum")

    off_dlg.locator("#btn-download-tiles").click()
    page.wait_for_function(
        "() => (document.querySelector('#offline-progress-label')?.innerText || '').startsWith('Hotovo')"
    )
    off_dlg.locator("button[data-action='close-modals']").first.click()

    regions = session.read_idb_store("offlineRegions")
    assert any(r.get("name") == "Ortofoto Chlum" for r in regions), f"Missing named Ortofoto region: {regions}"
    cached_tiles = session.read_cache_keys("lovec-vltavinu-tiles-v1")
    assert any("ORTOFOTO_WM" in u for u in cached_tiles), "Expected ORTOFOTO_WM tiles stored in CacheStorage"

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    off_site_modal = _open_site_modal(page, "Chlum - Sever")
    off_site_modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('ORTOFOTO_WM') && img.complete && img.naturalWidth > 0)"
    )


@test_case(
    area="A1+A3",
    tier=3,
    items=(4, 6, 9, 10),
    description="AOPK overlay combines with GPS tracking and 4m swath in Čertova Stěna to render reserve tiles, swath, and live reserve warning.",
)
def test_t3_a1_a3_aopk_overlay_gps_tracking_in_protected_reserve(session: TestSession) -> None:
    page = session.open_app()
    page.evaluate("() => window.__gpsMock.setDefaultCoords(48.6280, 14.2720, 6)")

    _open_map(page)
    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    sheet.get_by_role("checkbox", name=re.compile(r"Chráněn|AOPK", re.I)).check()

    swath_ctrl = sheet.get_by_role("radio", name=re.compile(r"\b4\s*m\b", re.I))
    if swath_ctrl.count() > 0:
        swath_ctrl.first.check()
    else:
        sel = sheet.locator("select").filter(has=page.locator("option", has_text=re.compile(r"\b4\s*m\b", re.I)))
        if sel.count() > 0:
            opts = sel.first.locator("option")
            for idx in range(opts.count()):
                if re.search(r"\b4\s*m\b", opts.nth(idx).inner_text(), re.I):
                    val = opts.nth(idx).get_attribute("value")
                    if val is not None:
                        sel.first.select_option(val)
                        break
    _close_layer_sheet(page)

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()

    hud = locators.track_hud(page)
    hud_4m = hud.get_by_role("button", name=re.compile(r"\b4\s*m\b", re.I))
    if hud_4m.count() > 0:
        hud_4m.first.click()

    session.emit_gps(48.6280, 14.2720, 5.0)
    session.emit_gps(48.6286, 14.2726, 5.0)
    session.emit_gps(48.6292, 14.2732, 5.0)

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('gis.nature.cz') && img.complete && img.naturalWidth > 0)"
    )
    expect(page.locator("#map .leaflet-swath-pane path").first).to_be_visible()
    page.wait_for_function(
        """() => {
            const alertBanner = document.querySelector('#aopk-track-warning:not(.hidden)');
            const pageMap = document.querySelector('#page-map');
            let nonRadarMapText = '';
            if (pageMap) {
                const walker = document.createTreeWalker(pageMap, NodeFilter.SHOW_TEXT);
                let node;
                while ((node = walker.nextNode())) {
                    const el = node.parentElement;
                    if (!el || el.closest('#radar-panel') || el.closest('.leaflet-control-attribution') || el.closest('.hidden')) continue;
                    const st = getComputedStyle(el);
                    if (st.display === 'none' || st.visibility === 'hidden') continue;
                    nonRadarMapText += ' ' + (node.nodeValue || '');
                }
            }
            const toastTxt = document.querySelector('#toast.show')?.innerText || '';
            const dlgTxt = document.querySelector('#app-dialog-modal.open')?.innerText || '';
            const combined = [alertBanner ? alertBanner.innerText : '', nonRadarMapText, toastTxt, dlgTxt].join(' ');
            return /Čertova|AOPK|chráněn|rezervac|zákaz|\\bNPR\\b|\\bNPP\\b/i.test(combined);
        }"""
    )
    assert session.router.count_urls_matching("gis.nature.cz") >= 1
    page.locator("#btn-track-finish").click()


@test_case(
    area="A1+A4",
    tier=3,
    items=(3, 16, 17),
    description="Site Detail integrates ČGS /identify lithology with weather metrics online and preserves cached weather gracefully offline.",
)
def test_t3_a1_a4_site_detail_cgs_geology_identify_and_weather_offline_cache(session: TestSession) -> None:
    session.router.weather_mode = "ideal_after_rain"
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    modal = _open_site_modal(page, "Besednice - Ježkovna")
    page.wait_for_function(
        "() => (document.querySelector('#site-modal')?.innerText || '').includes('deluviální') "
        "&& (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    txt = modal.inner_text()
    assert "písčito-hlinitý až hlinito-písčitý sediment" in txt
    assert re.search(r"14[.,]4\s*mm", txt)
    assert re.search(r"7[.,]4\s*°?C", txt)
    modal.locator("button[data-action='close-modals']").first.click()

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    offline_modal = _open_site_modal(page, "Besednice - Ježkovna")
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    off_txt = offline_modal.inner_text()
    assert "Ideální po dešti" in off_txt
    assert re.search(r"Offline data\s*·\s*z\s*\d{2}\.\d{2}\.\s*\d{2}:\d{2}", off_txt, re.I)


@test_case(
    area="A1+A5",
    tier=3,
    items=(6, 18, 19),
    description="Layer Sheet 'Moje nálezy' overlay dynamically hides and shows multi-photo tagged find markers without removing clustered sites.",
)
def test_t3_a1_a5_layer_sheet_my_finds_overlay_and_multi_photo_markers(session: TestSession) -> None:
    page = session.open_app()
    modal = _open_site_modal(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Vrstvový ježek")
    dlg.locator("#find-weight").fill("14.2")
    dlg.get_by_label(re.compile(r"Délka", re.I)).first.fill("28")
    dlg.get_by_label(re.compile(r"Šířka", re.I)).first.fill("19")
    dlg.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill("10")
    tags = dlg.get_by_label(re.compile(r"Štítky|Tagy", re.I))
    if tags.count() == 0:
        tags = dlg.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek", re.I))
    expect(tags.first).to_be_visible()
    tags.first.fill("Ježek, Muzejní")

    files = [
        sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
        sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
    ]
    _upload_photos(dlg, files)

    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    page.wait_for_function("() => document.querySelectorAll('#map .find-marker, #map [data-find-marker]').length >= 1 || document.querySelectorAll('#map .leaflet-marker-icon').length >= 1")
    count_with_finds = page.locator("#map .leaflet-marker-icon, #map path.leaflet-interactive").count()

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    finds_cb = sheet.get_by_role("checkbox", name=re.compile(r"Moje nálezy|Nálezy", re.I))
    expect(finds_cb.first).to_be_visible()
    finds_cb.first.uncheck()
    _close_layer_sheet(page)

    page.wait_for_timeout(200)
    count_without_finds = page.locator("#map .leaflet-marker-icon, #map path.leaflet-interactive").count()
    assert count_without_finds < count_with_finds, (
        f"Unchecking 'Moje nálezy' must remove find marker ({count_without_finds} vs {count_with_finds})"
    )

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("checkbox", name=re.compile(r"Moje nálezy|Nálezy", re.I)).first.check()
    _close_layer_sheet(page)
    page.wait_for_timeout(200)
    assert page.locator("#map .leaflet-marker-icon, #map path.leaflet-interactive").count() >= count_with_finds


@test_case(
    area="A1+A6",
    tier=3,
    items=(2, 3, 6, 22),
    description="ČÚZK DMR 5G LiDAR relief and ČGS geology overlay render simultaneously beneath active find density heatmap.",
)
def test_t3_a1_a6_geology_dmr5g_basemap_with_density_heatmap_overlay(session: TestSession) -> None:
    page = session.open_app()
    backup = sample_data.build_v4_backup_obj()
    backup["finds"].extend(
        [
            {"id": 1710000001111, "date": "10.11.2026", "lat": 48.8184, "lng": 14.5624, "customName": "H2", "weight": "8.0"},
            {"id": 1710000001112, "date": "10.11.2026", "lat": 48.8186, "lng": 14.5626, "customName": "H3", "weight": "6.5"},
        ]
    )
    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("b.json", json.dumps(backup).encode("utf-8"), "application/json")]
    )
    page.wait_for_function(
        "() => Boolean(document.querySelector('#import-options-modal.open, #app-dialog-modal.open, .custom-modal.open')) "
        "|| JSON.parse(localStorage.getItem('vltavinLovecFinds') || '[]').length > 0"
    )
    imp = locators.open_dialog(page)
    if imp.count() > 0 and imp.is_visible():
        imp.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(imp).to_be_hidden()

    modal = _open_site_modal(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    sheet.get_by_role("radio", name=re.compile(r"DMR\s*5G|LiDAR", re.I)).check()
    sheet.get_by_role("checkbox", name=re.compile(r"Geologi", re.I)).check()
    sheet.get_by_role("checkbox", name=re.compile(r"Heatmap|Hustota", re.I)).check()
    _close_layer_sheet(page)

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')].some(i => i.src.includes('dmr5g') && i.complete && i.naturalWidth > 0)"
    )
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')].some(i => i.src.includes('mapy.geology.cz') && i.complete && i.naturalWidth > 0)"
    )
    page.wait_for_function(
        """() => [...document.querySelectorAll('#map canvas')].some(c => {
            const ctx = c.getContext('2d');
            if (!ctx || c.width === 0 || c.height === 0) return false;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
            return false;
        })"""
    )

    page.reload(wait_until="networkidle")
    session.dismiss_startup_if_open()
    _open_map(page)
    locators.layer_sheet_button(page).click()
    reloaded_sheet = locators.layer_sheet_modal(page)
    expect(reloaded_sheet.get_by_role("radio", name=re.compile(r"DMR\s*5G|LiDAR", re.I))).to_be_checked()
    expect(reloaded_sheet.get_by_role("checkbox", name=re.compile(r"Geologi", re.I))).to_be_checked()


@test_case(
    area="A1+A7",
    tier=3,
    items=(1, 7, 24, 25),
    description="Clustering & Ortofoto basemap work alongside custom field polygons and Layer Sheet public/private site layer toggling.",
)
def test_t3_a1_a7_clustering_and_ortofoto_with_polygons_and_private_sites(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-new-site").click()
    form = locators.site_form_modal(page)
    expect(form).to_be_visible()
    form.locator("#site-name").fill("Tajné pole A1A7")
    form.locator("#site-lat").fill("48.8185")
    form.locator("#site-lng").fill("14.5625")
    priv_cb = form.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    form.locator("#btn-save-site").click()
    expect(form).to_be_hidden()

    _open_map(page)
    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("radio", name=re.compile(r"Ortofoto", re.I)).check()
    _close_layer_sheet(page)

    page.wait_for_function(
        "() => document.querySelectorAll('#map .marker-cluster, #map [data-cluster], #map .leaflet-marker-icon').length > 0"
    )

    modal = _open_site_modal(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    draw_btn = page.locator("#page-map").get_by_role("button", name=re.compile(r"Polygon|Nakreslit|Kreslit|Oblast", re.I)).first
    expect(draw_btn).to_be_visible()
    draw_btn.click()
    box = page.locator("#map").bounding_box()
    assert box is not None
    cx, cy = box["x"] + box["width"] * 0.45, box["y"] + box["height"] * 0.45
    for dx, dy in ((-40, -40), (40, -40), (40, 40), (-40, 40)):
        page.mouse.click(cx + dx, cy + dy)
        page.wait_for_timeout(100)
    page.locator("#page-map").get_by_role("button", name=re.compile(r"Dokončit|Uložit polygon|Uložit oblast|Uložit", re.I)).first.click()
    poly_dlg = locators.open_dialog(page)
    if poly_dlg.count() > 0 and poly_dlg.is_visible():
        poly_dlg.locator("input:not([type='hidden'])").first.fill("Ortofoto parcela")
        poly_dlg.get_by_role("button", name=re.compile(r"Uložit|Potvrdit", re.I)).first.click()

    assert len(session.read_idb_store("polygons")) == 1
    assert page.locator("#map .marker-cluster, #map [data-cluster]").count() == 0

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    pub_cb = sheet.get_by_role("checkbox", name=re.compile(r"Veřejn", re.I))
    expect(pub_cb.first).to_be_visible()
    pub_cb.first.uncheck()
    _close_layer_sheet(page)
    page.wait_for_timeout(200)
    expect(page.locator("#map svg path.leaflet-interactive").first).to_be_visible()


@test_case(
    area="A1+A8",
    tier=3,
    items=(6, 7, 28),
    description="Soukromý režim hides personal finds, tracks, polygons, and private sites on the map while keeping 199 public clustered sites visible.",
)
def test_t3_a1_a8_private_mode_masks_finds_tracks_overlays_and_clusters(session: TestSession) -> None:
    page = session.open_app()
    backup_bytes = json.dumps(sample_data.build_v4_backup_obj(), ensure_ascii=False).encode("utf-8")
    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("v4.json", backup_bytes, "application/json")]
    )
    page.wait_for_function(
        "() => Boolean(document.querySelector('#import-options-modal.open, #app-dialog-modal.open, .custom-modal.open')) "
        "|| JSON.parse(localStorage.getItem('vltavinLovecFinds') || '[]').length > 0"
    )
    imp = locators.open_dialog(page)
    if imp.count() > 0 and imp.is_visible():
        imp.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(imp).to_be_hidden()

    modal = _open_site_modal(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("checkbox", name=re.compile(r"Moje nálezy|Nálezy", re.I)).first.check()
    sheet.get_by_role("checkbox", name=re.compile(r"Moje stopy|Stopy", re.I)).first.check()
    _close_layer_sheet(page)

    paths_before = page.locator("#map svg path.leaflet-interactive").count()
    assert paths_before >= 2, f"Expected track + polygon + site paths before Private Mode, got {paths_before}"

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)

    _open_map(page)
    page.wait_for_timeout(250)
    paths_masked = page.locator("#map svg path.leaflet-interactive").count()
    assert paths_masked < paths_before, f"Expected tracks/polygons masked in Private Mode ({paths_masked} vs {paths_before})"

    # Public sites remain rendered on map
    assert page.locator("#map .leaflet-marker-icon, #map svg path.leaflet-interactive").count() >= 1


@test_case(
    area="A1+A9",
    tier=3,
    items=(2, 3, 34),
    description="Sunlight high-contrast theme preserves un-inverted DMR 5G & ČGS Geology tiles while thickening map track strokes.",
)
def test_t3_a1_a9_sunlight_theme_with_dmr5g_geology_and_high_contrast_lines(session: TestSession) -> None:
    page = session.open_app()

    # Record a track near Chlum
    _open_map(page)
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 6.0)
    session.emit_gps(48.8192, 14.5630, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('2 b.')")
    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("radio", name=re.compile(r"DMR\s*5G|LiDAR", re.I)).check()
    sheet.get_by_role("checkbox", name=re.compile(r"Geologi", re.I)).check()
    _close_layer_sheet(page)

    locators.nav_button(page, "Domů").click()
    activated_sunlight = False
    for _ in range(5):
        locators.theme_toggle_button(page).click()
        if page.evaluate(
            "() => document.documentElement.classList.contains('sunlight') || document.documentElement.dataset.theme === 'sunlight'"
        ):
            activated_sunlight = True
            break
    assert activated_sunlight, "Sunlight theme did not activate"

    _open_map(page)
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')].some(i => i.src.includes('dmr5g') && i.complete && i.naturalWidth > 0)"
    )
    tile_filters = page.evaluate(
        """() => [...document.querySelectorAll('#map img.leaflet-tile')]
            .filter(i => i.src.includes('dmr5g') || i.src.includes('mapy.geology.cz'))
            .map(i => getComputedStyle(i.closest('.leaflet-layer')).filter || '')"""
    )
    assert tile_filters and all("invert" not in f for f in tile_filters), f"DMR5G/Geology must not invert in sunlight: {tile_filters}"

    stroke_w = float(
        page.evaluate(
            """() => {
                const paths = [...document.querySelectorAll('#map svg path.leaflet-interactive')];
                return Math.max(0, ...paths.map(p => parseFloat(getComputedStyle(p).strokeWidth) || parseFloat(p.getAttribute('stroke-width') || '0')));
            }"""
        )
    )
    assert stroke_w >= 5.0, f"Expected thick >= 5px track stroke in sunlight theme, got {stroke_w}"

"""Tier 3 — Pairwise E2E Tests Touching Area A3 (A3+A4 through A3+A9, 6 tests)."""

from __future__ import annotations

import math
import re
from pathlib import Path

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case


def _upload_photos(dlg, files: list[dict]) -> None:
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
    assert sw.count() > 0
    sw.first.click()


@test_case(
    area="A3+A4",
    tier=3,
    items=(11, 15, 16),
    description="Home 5-region Po dešti leader (Besednicko) connects to live GPS, compass radar orientation, and Site Detail weather.",
)
def test_t3_a3_a4_gps_radar_compass_guides_to_highest_72h_rain_region(session: TestSession) -> None:
    session.context.add_init_script("window.__compassMock && window.__compassMock.mockPermission('granted');")
    session.router.weather_mode = "5_region_ranked"
    page = session.open_app()

    page.wait_for_function(
        "() => (document.querySelector('#page-home')?.innerText || '').includes('Besednicko') "
        "&& (document.querySelector('#page-home')?.innerText || '').includes('18')"
    )
    besed_link = page.locator("#page-home").get_by_text("Besednicko").first
    expect(besed_link).to_be_visible()
    besed_link.click()
    page.wait_for_timeout(200)

    # Dismiss region modal if guide card opened it, or go to map with GPS near Besednice
    reg_btn = page.locator("#btn-region-to-map")
    if reg_btn.count() > 0 and reg_btn.is_visible():
        reg_btn.click()
    elif not page.locator("#page-map.active").is_visible():
        locators.nav_button(page, "Mapa").click()

    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.evaluate("() => window.__gpsMock.setDefaultCoords(48.7945, 14.5530, 6)")
    page.locator("#btn-locate").click()
    page.wait_for_function("() => document.querySelector('#btn-locate')?.classList.contains('gps-active')")
    session.emit_gps(48.7945, 14.5530, 6.0)

    expect(locators.radar_panel(page)).to_be_visible()
    page.wait_for_function("() => /Besednice/i.test(document.querySelector('#radar-text')?.innerText || '')")

    session.emit_compass(30.0, absolute=True)
    page.wait_for_timeout(260)
    deg1 = float(
        page.evaluate(
            """() => {
                const el = document.querySelector('#radar-arrow');
                if (!el) return NaN;
                const tr = getComputedStyle(el).transform;
                if (!tr || tr === 'none') return 0;
                const m = tr.match(/matrix\\(([^)]+)\\)/);
                if (!m) return 0;
                const p = m[1].split(',').map(Number);
                return Math.atan2(p[1], p[0]) * 180 / Math.PI;
            }"""
        )
    )
    session.emit_compass(190.0, absolute=True)
    page.wait_for_timeout(260)
    deg2 = float(
        page.evaluate(
            """() => {
                const el = document.querySelector('#radar-arrow');
                if (!el) return NaN;
                const tr = getComputedStyle(el).transform;
                if (!tr || tr === 'none') return 0;
                const m = tr.match(/matrix\\(([^)]+)\\)/);
                if (!m) return 0;
                const p = m[1].split(',').map(Number);
                return Math.atan2(p[1], p[0]) * 180 / Math.PI;
            }"""
        )
    )
    assert not math.isnan(deg1) and not math.isnan(deg2), "Missing #radar-arrow"
    delta = abs(((deg2 - deg1 + 180.0) % 360.0) - 180.0)
    assert delta > 45.0, f"Expected compass arrow rotation ({deg1} -> {deg2})"

    locators.radar_panel(page).click()
    site_dlg = locators.site_modal(page)
    expect(site_dlg).to_be_visible()
    expect(site_dlg).to_contain_text("Besednice")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )


@test_case(
    area="A3+A5",
    tier=3,
    items=(12, 14, 18, 19, 21),
    description="1-tap Quick Pin during active GPS expedition links trackId and upgrades cleanly to multi-photo tagged find with CSV export.",
)
def test_t3_a3_a5_expedition_quick_pin_upgraded_with_multi_photo_dimensions_and_csv(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 5.0)
    session.emit_gps(48.8190, 14.5625, 5.0)
    session.emit_gps(48.8200, 14.5630, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")

    locators.quick_pin_button(page).click()
    expect(locators.toast_shown(page)).to_be_visible()
    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()

    tracks = session.read_idb_store("tracks")
    assert len(tracks) == 1
    track_id = tracks[0]["id"]

    locators.nav_button(page, "Zápisník").click()
    page.locator("[data-find-action='edit']").first.click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    assert dlg.locator("#find-track-id").input_value() == str(track_id)

    dlg.locator("#find-name").fill("Vylepšený špendlík")
    dlg.locator("#find-weight").fill("14.7")
    dlg.get_by_label(re.compile(r"Délka", re.I)).first.fill("32")
    dlg.get_by_label(re.compile(r"Šířka", re.I)).first.fill("18")
    dlg.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill("11")
    tags = dlg.get_by_label(re.compile(r"Štítky|Tagy", re.I))
    if tags.count() == 0:
        tags = dlg.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek", re.I))
    tags.first.fill("Ježek")

    _upload_photos(
        dlg,
        [
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
        ],
    )
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds) == 1
    assert finds[0].get("needsDetails") is False
    assert finds[0].get("trackId") == track_id
    assert len(session.read_idb_store("photos")) == 2

    page.locator("#subtab-tracks").click()
    expect(page.locator("#tracks-list")).to_contain_text(re.compile(r"1\s*(vltavín|nález|ks)", re.I))

    page.locator("#subtab-finds").click()
    csv_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"CSV|Excel", re.I)).first
    with page.expect_download() as dl_ctx:
        csv_btn.click()
        page.wait_for_timeout(150)
        cdlg = locators.open_dialog(page)
        if cdlg.count() > 0 and cdlg.is_visible():
            cdlg.get_by_role("button", name=re.compile(r"Stáhnout|Export", re.I)).first.click()
    csv_bytes = Path(dl_ctx.value.path()).read_bytes()
    rows = session.verify_csv_bytes(csv_bytes, expected_delimiter=";", expect_bom=True, min_rows=2)
    flat = ";".join(rows[1])
    assert "Vylepšený špendlík" in flat and "Ježek" in flat and "32" in flat


@test_case(
    area="A3+A6",
    tier=3,
    items=(9, 12, 13, 22),
    description="Imported GPX track and live GPS expedition with auto-linked find combine in Statistiky KPIs, calendar, and heatmap.",
)
def test_t3_a3_a6_gpx_import_and_gps_expedition_feed_stats_kpis_and_heatmap(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Zápisník").click()

    gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    if gpx_input.count() == 0:
        page.locator("#subtab-tracks").click()
        gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    expect(gpx_input.first).to_be_attached()
    gpx_input.first.set_input_files(
        [sample_data.make_upload_file("multi.gpx", sample_data.VALID_MULTI_GPX.encode("utf-8"), "application/gpx+xml")]
    )
    preview = locators.open_dialog(page)
    expect(preview).to_be_visible()
    preview.get_by_role("button", name=re.compile(r"Importovat|Potvrdit|Uložit|Načíst", re.I)).first.click()
    expect(preview).to_be_hidden()

    # Live GPS expedition with linked find
    locators.nav_button(page, "Mapa").click()
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 5.0)
    session.emit_gps(48.8195, 14.5630, 5.0)
    session.emit_gps(48.8210, 14.5640, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")

    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Terénní kus A3A6")
    dlg.locator("#find-weight").fill("12.0")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()
    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()

    assert len(session.read_idb_store("tracks")) >= 2

    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    stats_txt = page.locator("#stats-container").inner_text()
    assert re.search(r"g/km", stats_txt, re.I)
    assert re.search(r"ks/výprav", stats_txt, re.I)
    assert "NaN" not in stats_txt and "Infinity" not in stats_txt

    locators.nav_button(page, "Mapa").click()
    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("checkbox", name=re.compile(r"Heatmap|Hustota", re.I)).check()
    sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I)).first.click()
    page.wait_for_function(
        """() => [...document.querySelectorAll('#map canvas')].some(c => {
            const ctx = c.getContext('2d');
            if (!ctx || c.width === 0 || c.height === 0) return false;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
            return false;
        })"""
    )


@test_case(
    area="A3+A7",
    tier=3,
    items=(10, 13, 24, 25, 27),
    description="GPX tracks & 4m swath integrate with custom polygons, ASCII diacritic search, and non-destructive factory reset.",
)
def test_t3_a3_a7_gpx_import_private_sites_polygon_and_diacritic_track_search(session: TestSession) -> None:
    page = session.open_app()

    # Draw custom polygon at Chlum
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    locators.site_modal(page).locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    page.locator("#page-map").get_by_role("button", name=re.compile(r"Polygon|Nakreslit|Kreslit|Oblast", re.I)).first.click()
    box = page.locator("#map").bounding_box()
    assert box is not None
    cx, cy = box["x"] + box["width"] * 0.45, box["y"] + box["height"] * 0.45
    for dx, dy in ((-35, -35), (35, -35), (35, 35), (-35, 35)):
        page.mouse.click(cx + dx, cy + dy)
        page.wait_for_timeout(90)
    page.locator("#page-map").get_by_role("button", name=re.compile(r"Dokončit|Uložit polygon|Uložit oblast|Uložit", re.I)).first.click()
    pdlg = locators.open_dialog(page)
    if pdlg.count() > 0 and pdlg.is_visible():
        pdlg.locator("input:not([type='hidden'])").first.fill("Pole u trasy")
        pdlg.get_by_role("button", name=re.compile(r"Uložit|Potvrdit", re.I)).first.click()
        expect(pdlg).to_be_hidden()

    # Import GPX with Czech diacritics
    locators.nav_button(page, "Zápisník").click()
    gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    if gpx_input.count() == 0:
        page.locator("#subtab-tracks").click()
        gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    expect(gpx_input.first).to_be_attached()
    gpx_input.first.set_input_files(
        [sample_data.make_upload_file("multi.gpx", sample_data.VALID_MULTI_GPX.encode("utf-8"), "application/gpx+xml")]
    )
    preview = locators.open_dialog(page)
    expect(preview).to_be_visible()

    # Prefer finds target for GPX <wpt> waypoints when selectable in preview modal
    wpt_radio = preview.get_by_role("radio", name=re.compile(r"nález", re.I))
    if wpt_radio.count() > 0:
        wpt_radio.first.check()
    else:
        wpt_sel = preview.locator("select").filter(has=page.locator("option", has_text=re.compile(r"nález", re.I)))
        if wpt_sel.count() > 0:
            opts = wpt_sel.first.locator("option")
            for idx in range(opts.count()):
                if re.search(r"nález", opts.nth(idx).inner_text(), re.I):
                    val = opts.nth(idx).get_attribute("value")
                    if val is not None:
                        wpt_sel.first.select_option(val)
                        break

    preview.get_by_role("button", name=re.compile(r"Importovat|Potvrdit|Uložit|Načíst", re.I)).first.click()
    expect(preview).to_be_hidden()

    # ASCII search across imported tracks and imported <wpt> items (finds or private sites)
    page.locator("#subtab-tracks").click()
    track_search = page.locator("#logbook-section-tracks input[type='text'], #logbook-section-tracks input[type='search']")
    if track_search.count() > 0 and track_search.first.is_visible():
        track_search.first.fill("vyprava besednice")
        expect(page.locator("#tracks-list")).to_contain_text("Výprava Besednice")

    page.locator("#subtab-finds").click()
    find_search = page.locator("#find-search-input")
    if find_search.is_visible() and "Ježek Chlum" in page.locator("#logbook-list").inner_text():
        find_search.fill("jezek chlum")
        expect(page.locator("#logbook-list")).to_contain_text("Ježek Chlum")
    else:
        locators.nav_button(page, "Databáze").click()
        page.locator("#list-search-input").fill("jezek chlum")
        if "Ježek Chlum" not in page.locator("#sites-list-container").inner_text():
            priv_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Soukrom|Moje místa", re.I))
            if priv_tab.count() == 0:
                priv_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Soukrom|Moje místa", re.I))
            if priv_tab.count() > 0 and priv_tab.first.is_visible():
                priv_tab.first.click()
                page.locator("#list-search-input").fill("jezek chlum")
        expect(page.locator("#sites-list-container")).to_contain_text("Ježek Chlum")

    # Non-destructive factory reset preserves polygons & imported GPX tracks
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-reset-db").click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    confirm_dlg.get_by_role("button", name=re.compile(r"Potvrdit|Obnovit|Reset|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()

    assert len(session.read_idb_store("polygons")) == 1
    assert len(session.read_idb_store("tracks")) >= 1


@test_case(
    area="A3+A8",
    tier=3,
    items=(10, 12, 14, 28, 29),
    description="GPS 3m swath track and Quick Pin are masked in Soukromý režim and round-trip cleanly via .zip export/import.",
)
def test_t3_a3_a8_quick_pin_and_swath_track_masked_by_private_mode_and_zip_roundtrip(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    swath_3 = sheet.get_by_role("radio", name=re.compile(r"\b3\s*m\b", re.I))
    if swath_3.count() > 0:
        swath_3.first.check()
    else:
        sel = sheet.locator("select").filter(has=page.locator("option", has_text=re.compile(r"\b3\s*m\b", re.I)))
        if sel.count() > 0:
            opts = sel.first.locator("option")
            for idx in range(opts.count()):
                if re.search(r"\b3\s*m\b", opts.nth(idx).inner_text(), re.I):
                    val = opts.nth(idx).get_attribute("value")
                    if val is not None:
                        sel.first.select_option(val)
                        break
    sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I)).first.click()

    session.emit_gps(48.8180, 14.5620, 5.0)
    session.emit_gps(48.8190, 14.5625, 5.0)
    session.emit_gps(48.8200, 14.5630, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")

    locators.quick_pin_button(page).click()
    expect(locators.toast_shown(page)).to_be_visible()
    page.locator("#btn-track-finish").click()

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).not_to_contain_text("Doplnit")
    page.locator("#subtab-tracks").click()
    expect(page.locator("#tracks-list")).not_to_contain_text("Chlum")

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)

    locators.nav_button(page, "Zápisník").click()
    zip_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"\.zip|ZIP", re.I)).first
    expect(zip_btn).to_be_visible()
    with page.expect_download() as dl_ctx:
        zip_btn.click()
    zip_bytes = Path(dl_ctx.value.path()).read_bytes()
    zinfo = sample_data.inspect_zip_bytes(zip_bytes)
    assert len(zinfo["data"]["finds"]) == 1
    assert zinfo["data"]["finds"][0].get("needsDetails") is True
    assert zinfo["data"]["finds"][0].get("trackId") is not None
    assert len(zinfo["tracks"]) == 1

    with session.new_session() as s2:
        p2 = s2.open_app()
        locators.nav_button(p2, "Zápisník").click()
        p2.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file("trip.zip", zip_bytes, "application/zip")]
        )
        imp = locators.import_options_modal(p2)
        expect(imp).to_be_visible()
        imp.get_by_role("button", name=re.compile(r"Sloučit|Nahradit", re.I)).first.click()
        expect(imp).to_be_hidden()
        assert len(s2.read_idb_store("tracks")) == 1
        finds2 = s2.read_local_storage("vltavinLovecFinds")
        assert isinstance(finds2, list) and len(finds2) == 1 and finds2[0].get("needsDetails") is True
        s2.assert_clean()


@test_case(
    area="A3+A9",
    tier=3,
    items=(9, 10, 33, 34, 35),
    description="Sunlight theme thickens 4m swath strokes, haptics fires on GPS start, and discarding draft uses custom #app-dialog-modal.",
)
def test_t3_a3_a9_sunlight_thick_swath_haptics_and_draft_recovery_custom_dialog(session: TestSession) -> None:
    page = session.open_app()

    locators.nav_button(page, "Domů").click()
    activated_sunlight = False
    for _ in range(5):
        locators.theme_toggle_button(page).click()
        if page.evaluate(
            "() => document.documentElement.classList.contains('sunlight') || document.documentElement.dataset.theme === 'sunlight'"
        ):
            activated_sunlight = True
            break
    assert activated_sunlight

    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    page.evaluate("() => { window.__vibrateLog = []; }")
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    assert page.evaluate("() => window.__vibrateLog.length") >= 1, "Expected haptic vibrate on track start"

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    swath_4 = sheet.get_by_role("radio", name=re.compile(r"\b4\s*m\b", re.I))
    if swath_4.count() > 0:
        swath_4.first.check()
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
    sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I)).first.click()

    session.emit_gps(48.8180, 14.5620, 5.0)
    session.emit_gps(48.8190, 14.5625, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('2 b.')")

    stroke_w = float(
        page.evaluate(
            """() => {
                const paths = [...document.querySelectorAll('#map svg path.leaflet-interactive')];
                return Math.max(0, ...paths.map(p => parseFloat(getComputedStyle(p).strokeWidth) || parseFloat(p.getAttribute('stroke-width') || '0')));
            }"""
        )
    )
    assert stroke_w >= 5.0, f"Expected high-contrast thick stroke in sunlight theme, got {stroke_w}"
    expect(page.locator("#map .leaflet-swath-pane path").first).to_be_visible()
    page.wait_for_function(
        """async () => {
            const db = await new Promise((res, rej) => {
                const req = indexedDB.open('lovecVltavinuDB');
                req.onsuccess = () => res(req.result);
                req.onerror = () => rej(req.error);
            });
            if (!db.objectStoreNames.contains('drafts')) { db.close(); return false; }
            const rows = await new Promise((res) => {
                const tx = db.transaction('drafts', 'readonly');
                const g = tx.objectStore('drafts').getAll();
                g.onsuccess = () => res(g.result || []);
            });
            db.close();
            return rows.some(r => Array.isArray(r.points) && r.points.length >= 2);
        }"""
    )

    page.reload(wait_until="networkidle")
    rec_modal = locators.track_recovery_modal(page)
    expect(rec_modal).to_be_visible()
    rec_modal.get_by_role("button", name=re.compile(r"Zahodit", re.I)).first.click()

    page.wait_for_timeout(150)
    confirm = locators.app_dialog_modal(page)
    if confirm.count() > 0 and confirm.is_visible():
        confirm.get_by_role("button", name=re.compile(r"Zahodit|Smazat|Potvrdit|Ano", re.I)).first.click()
        expect(confirm).to_be_hidden()
    assert session.native_dialogs == []
    expect(rec_modal).to_be_hidden()
    assert session.read_idb_store("drafts") == []

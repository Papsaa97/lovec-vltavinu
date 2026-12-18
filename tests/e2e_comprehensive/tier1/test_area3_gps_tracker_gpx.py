"""Tier 1 — Area A3: GPS Tracking, Draft Recovery, Swath, Compass, Trip Link, GPX Import & Quick Pin (6 tests)."""

from __future__ import annotations

import math
import re

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A3"


def _set_swath_width(page: Page, option_pattern: str) -> None:
    pat = re.compile(option_pattern, re.I)
    hud = locators.track_hud(page)
    if hud.is_visible():
        hud_btn = hud.get_by_role("button", name=pat)
        if hud_btn.count() > 0:
            hud_btn.first.click()
            return
        hud_sel = hud.locator("select")
        if hud_sel.count() > 0:
            opts = hud_sel.first.locator("option")
            for idx in range(opts.count()):
                if pat.search(opts.nth(idx).inner_text()):
                    val = opts.nth(idx).get_attribute("value")
                    if val is not None:
                        hud_sel.first.select_option(val)
                        return

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()

    radio = sheet.get_by_role("radio", name=pat)
    btn = sheet.get_by_role("button", name=pat)
    if radio.count() > 0:
        radio.first.check()
    elif btn.count() > 0:
        btn.first.click()
    else:
        sel = sheet.locator("select").filter(has=page.locator("option", has_text=pat))
        assert sel.count() > 0, f"Swath width option {option_pattern!r} not found in Track HUD or Layer Sheet"
        opts = sel.first.locator("option")
        picked = False
        for idx in range(opts.count()):
            if pat.search(opts.nth(idx).inner_text()):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    sel.first.select_option(val)
                    picked = True
                    break
        assert picked, f"Swath option {option_pattern!r} not selectable"

    close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
    if close_btn.count() > 0:
        close_btn.first.click()
    else:
        page.keyboard.press("Escape")
    expect(sheet).to_be_hidden()


def _get_arrow_rotation_deg(page: Page) -> float:
    return float(
        page.evaluate(
            """() => {
                const el = document.querySelector('#radar-arrow');
                if (!el) return NaN;
                const tr = getComputedStyle(el).transform;
                if (!tr || tr === 'none') {
                    const m = (el.style.transform || '').match(/rotate\\(([-\\d.]+)deg\\)/);
                    return m ? parseFloat(m[1]) : 0;
                }
                const nums = tr.match(/matrix\\(([^)]+)\\)/);
                if (!nums) return 0;
                const parts = nums[1].split(',').map(Number);
                return Math.atan2(parts[1], parts[0]) * (180 / Math.PI);
            }"""
        )
    )


@test_case(
    area=AREA,
    tier=1,
    items=(9,),
    description="Active GPS expedition autosaves points to IndexedDB drafts and resumes via #track-recovery-modal after reload.",
)
def test_t1_a3_track_autosave_draft_and_continue_recovery(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()

    session.emit_gps(48.8180, 14.5620, 6.0)
    session.emit_gps(48.8190, 14.5625, 6.0)
    session.emit_gps(48.8205, 14.5632, 6.0)

    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")
    dist_before = page.locator("#track-hud-dist").inner_text().strip()
    assert not dist_before.startswith("0 "), f"Expected non-zero track distance, got {dist_before!r}"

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
            return rows.some(r => Array.isArray(r.points) && r.points.length >= 3 && r.distanceM > 0);
        }"""
    )

    drafts = session.read_idb_store("drafts")
    assert len(drafts) == 1
    assert len(drafts[0]["points"]) >= 3
    assert drafts[0]["distanceM"] > 0

    # Simulate crash / reload (persist last GPS point across reload so 15 ms watchPosition tick stays at last point)
    session.set_gps_default(48.8205, 14.5632, 6.0)
    page.reload(wait_until="networkidle")
    rec_modal = locators.track_recovery_modal(page)
    expect(rec_modal).to_be_visible()

    rec_modal.get_by_role("button", name=re.compile(r"Pokračovat", re.I)).click()
    expect(rec_modal).to_be_hidden()
    expect(locators.track_hud(page)).to_be_visible()
    expect(page.locator("#track-hud-status")).to_contain_text("3 b.")

    session.emit_gps(48.8215, 14.5640, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('4 b.')")

    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()

    tracks = session.read_idb_store("tracks")
    assert len(tracks) == 1
    assert len(tracks[0]["points"]) >= 4
    assert session.read_idb_store("drafts") == []


@test_case(
    area=AREA,
    tier=1,
    items=(10,),
    description="Coverage swath width toggles between 3 m, 4 m, and Vyp in swathPane and persists in mapPrefs.",
)
def test_t1_a3_coverage_swath_width_3m_4m_off_toggle(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 6.0)
    session.emit_gps(48.8190, 14.5620, 6.0)
    session.emit_gps(48.8195, 14.5625, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")

    # Zoom to z >= 18 so real-meter 3 m / 4 m swath widths exceed centerline (> 4 px)
    page.locator("#map").focus()
    for _ in range(3):
        page.keyboard.press("+")
        page.wait_for_timeout(120)
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => /\\/(1[89]|20)\\//.test(img.src))"
    )

    _set_swath_width(page, r"\b3\s*m\b")
    swath_paths = page.locator("#map .leaflet-swath-pane path")
    expect(swath_paths.first).to_be_visible()
    width_3m = float(
        swath_paths.first.evaluate("el => parseFloat(getComputedStyle(el).strokeWidth) || parseFloat(el.getAttribute('stroke-width') || '0')")
    )
    assert width_3m > 4.0, f"Expected real-meter swath strokeWidth > centerline at 3m, got {width_3m}"
    prefs_3m = session.read_local_storage("vltavinMapPrefs_v1")
    assert isinstance(prefs_3m, dict) and prefs_3m.get("swathWidthM") == 3

    _set_swath_width(page, r"\b4\s*m\b")
    width_4m = float(
        swath_paths.first.evaluate("el => parseFloat(getComputedStyle(el).strokeWidth) || parseFloat(el.getAttribute('stroke-width') || '0')")
    )
    assert width_4m > width_3m, f"Expected 4m swath ({width_4m}) > 3m swath ({width_3m})"
    prefs_4m = session.read_local_storage("vltavinMapPrefs_v1")
    assert isinstance(prefs_4m, dict) and prefs_4m.get("swathWidthM") == 4

    _set_swath_width(page, r"Vyp|0\s*m|Bez")
    expect(swath_paths).to_have_count(0)
    prefs_off = session.read_local_storage("vltavinMapPrefs_v1")
    assert isinstance(prefs_off, dict) and prefs_off.get("swathWidthM") == 0


@test_case(
    area=AREA,
    tier=1,
    items=(11,),
    description="Live DeviceOrientation compass rotates #radar-arrow according to heading while preserving site modal tap.",
)
def test_t1_a3_live_compass_device_orientation_rotation(session: TestSession) -> None:
    session.context.add_init_script("window.__compassMock && window.__compassMock.mockPermission('granted');")
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    expect(locators.radar_panel(page)).to_be_visible()

    compass_btn = page.get_by_role("button", name=re.compile(r"Kompas", re.I))
    if compass_btn.count() > 0 and compass_btn.first.is_visible():
        compass_btn.first.click()

    session.emit_compass(45.0, absolute=True)
    page.wait_for_timeout(350)
    deg_45 = _get_arrow_rotation_deg(page)
    assert not math.isnan(deg_45)

    session.emit_compass(185.0, absolute=True)
    page.wait_for_timeout(350)
    deg_185 = _get_arrow_rotation_deg(page)
    assert not math.isnan(deg_185)

    delta = abs(((deg_185 - deg_45 + 180.0) % 360.0) - 180.0)
    assert delta > 45.0, f"Expected #radar-arrow rotation to react to compass heading changes (45°={deg_45}, 185°={deg_185})"

    locators.radar_panel(page).click()
    expect(locators.site_modal(page)).to_be_visible()


@test_case(
    area=AREA,
    tier=1,
    items=(12,),
    description="Finds logged during an active expedition auto-link trackId and update the expedition summary.",
)
def test_t1_a3_expedition_find_auto_linking_and_summary(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 6.0)
    session.emit_gps(48.8190, 14.5625, 6.0)
    session.emit_gps(48.8200, 14.5630, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")

    for name, weight in (("Vltavín z výpravy 1", "11.5"), ("Vltavín z výpravy 2", "4.5")):
        locators.add_find_button(page).click()
        dlg = locators.add_find_modal(page)
        expect(dlg).to_be_visible()

        track_sel = locators.find_track_select(page)
        expect(track_sel).to_be_visible()
        selected_val = track_sel.input_value()
        assert selected_val not in ("", "none", "null"), f"Active expedition must be pre-selected in #find-track-id, got {selected_val!r}"

        dlg.locator("#find-name").fill(name)
        dlg.locator("#find-weight").fill(weight)
        dlg.locator("#btn-save-find").click()
        expect(dlg).to_be_hidden()

    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()

    tracks = session.read_idb_store("tracks")
    assert len(tracks) == 1
    track_id = tracks[0]["id"]
    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds) == 2
    assert all(f.get("trackId") == track_id for f in finds), f"Finds missing linked trackId={track_id}: {finds}"

    locators.nav_button(page, "Zápisník").click()
    tracks_tab = page.locator("#subtab-tracks")
    tracks_tab.click()
    tracks_list = page.locator("#tracks-list")
    expect(tracks_list).to_be_visible()
    summary_text = tracks_list.inner_text()
    assert re.search(r"Výprava.*2\s*(vltavín|nález|ks)", summary_text, re.I), f"Missing linked summary: {summary_text}"


@test_case(
    area=AREA,
    tier=1,
    items=(13,),
    description="GPX import parses <trk>, <rte>, and <wpt> with preview modal, XML unescaping, and map/logbook rendering.",
)
def test_t1_a3_gpx_import_trk_rte_wpt_preview(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Zápisník").click()

    gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    if gpx_input.count() == 0:
        page.locator("#subtab-tracks").click()
        gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    assert gpx_input.count() >= 1, "Expected GPX file input in #page-logbook"

    gpx_input.first.set_input_files(
        [sample_data.make_upload_file("trasa.gpx", sample_data.VALID_MULTI_GPX.encode("utf-8"), "application/gpx+xml")]
    )

    preview_dlg = locators.open_dialog(page)
    expect(preview_dlg).to_be_visible()
    preview_txt = preview_dlg.inner_text()
    assert "Výprava Besednice <pole>" in preview_txt or "Ježek Chlum" in preview_txt

    preview_dlg.get_by_role("button", name=re.compile(r"Importovat|Potvrdit|Uložit|Načíst", re.I)).first.click()
    expect(preview_dlg).to_be_hidden()

    page.locator("#subtab-tracks").click()
    expect(page.locator("#tracks-list")).to_contain_text("Výprava Besednice <pole>")

    tracks = session.read_idb_store("tracks")
    assert len(tracks) >= 1
    assert any(t.get("source") == "gpx_import" for t in tracks), f"Expected gpx_import source in tracks: {tracks}"

    page.locator("#subtab-finds").click()
    finds_txt = page.locator("#logbook-list").inner_text()
    locators.nav_button(page, "Databáze").click()
    sites_txt = page.locator("#sites-list-container").inner_text()
    assert "Ježek Chlum & okolí" in finds_txt or "Ježek Chlum & okolí" in sites_txt

    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map path.leaflet-interactive").first).to_be_visible()


@test_case(
    area=AREA,
    tier=1,
    items=(14,),
    description="1-tap #btn-quick-pin saves GPS+time immediately with needsDetails badge and clears flag after edit.",
)
def test_t1_a3_quick_pin_one_tap_needs_details_and_edit(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    page.locator("#btn-locate").click()
    page.wait_for_function("() => document.querySelector('#btn-locate')?.classList.contains('gps-active')")

    quick_btn = locators.quick_pin_button(page)
    expect(quick_btn).to_be_visible()
    quick_btn.click()

    expect(locators.add_find_modal(page)).to_be_hidden()
    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    assert re.search(r"Upravit|Foto", toast.inner_text(), re.I)

    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds) == 1
    assert finds[0].get("needsDetails") is True
    assert abs(float(finds[0]["lat"]) - 48.818) < 0.01

    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).to_contain_text(re.compile(r"Doplnit", re.I))

    page.locator("[data-find-action='edit']").first.click()
    edit_dlg = locators.add_find_modal(page)
    expect(edit_dlg).to_be_visible()
    edit_dlg.locator("#find-name").fill("Dokončený rychlý špendlík")
    edit_dlg.locator("#find-weight").fill("8.3")
    edit_dlg.locator("#btn-save-find").click()
    expect(edit_dlg).to_be_hidden()

    updated_finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(updated_finds, list) and len(updated_finds) == 1
    assert updated_finds[0].get("needsDetails") is False
    expect(page.locator("#logbook-list")).to_contain_text("Dokončený rychlý špendlík")
    expect(page.locator("#logbook-list")).not_to_contain_text(re.compile(r"Doplnit detaily", re.I))

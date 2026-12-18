"""Tier 2 — Area A3: GPS Tracker, Draft Recovery, Compass, AOPK Warning & GPX Edge Cases (5 tests)."""

from __future__ import annotations

import math
import re

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A3"


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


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


def _parse_hud_seconds(timer_text: str) -> int:
    parts = [int(p) for p in timer_text.strip().split(":") if p.isdigit()]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    raise AssertionError(f"Unexpected track HUD timer text: {timer_text!r}")


@test_case(
    area=AREA,
    tier=2,
    items=(9,),
    description="Track recovery modal cleanly supports both 'Uložit' (finalize) and 'Zahodit' (discard) draft branches.",
)
def test_t2_a3_draft_recovery_save_and_discard_branches(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    # Branch 1: Save draft directly from recovery modal
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 6.0)
    session.emit_gps(48.8190, 14.5625, 6.0)
    session.emit_gps(48.8200, 14.5630, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")
    page.wait_for_function(
        """async () => {
            const db = await new Promise((res, rej) => {
                const r = indexedDB.open('lovecVltavinuDB');
                r.onsuccess = () => res(r.result);
                r.onerror = () => rej(r.error);
            });
            if (!db.objectStoreNames.contains('drafts')) { db.close(); return false; }
            const rows = await new Promise(res => {
                const g = db.transaction('drafts', 'readonly').objectStore('drafts').getAll();
                g.onsuccess = () => res(g.result || []);
            });
            db.close();
            return rows.length >= 1 && (rows[0].points || []).length >= 3;
        }"""
    )

    page.reload(wait_until="networkidle")
    rec_modal = locators.track_recovery_modal(page)
    expect(rec_modal).to_be_visible()
    save_btn = rec_modal.get_by_role("button", name=re.compile(r"Uložit", re.I)).first
    expect(save_btn).to_be_visible()
    save_btn.click()
    expect(rec_modal).to_be_hidden()
    expect(locators.track_hud(page)).to_be_hidden()

    tracks = session.read_idb_store("tracks")
    assert len(tracks) == 1, f"Expected draft saved into tracks store, got {tracks}"
    assert len(tracks[0]["points"]) >= 3
    assert tracks[0]["distanceM"] > 0
    assert session.read_idb_store("drafts") == []

    # Branch 2: Discard draft directly from recovery modal
    locators.nav_button(page, "Mapa").click()
    session.set_gps_default(48.8210, 14.5640, 6.0)
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8210, 14.5640, 6.0)
    session.emit_gps(48.8220, 14.5645, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('2 b.')")
    page.wait_for_timeout(200)

    page.reload(wait_until="networkidle")
    rec_modal = locators.track_recovery_modal(page)
    expect(rec_modal).to_be_visible()
    discard_btn = rec_modal.get_by_role("button", name=re.compile(r"Zahodit|Smazat|Zrušit", re.I)).first
    expect(discard_btn).to_be_visible()
    discard_btn.click()
    page.wait_for_timeout(150)
    confirm = locators.app_dialog_modal(page)
    if confirm.count() > 0 and confirm.is_visible():
        confirm.get_by_role("button", name=re.compile(r"Zahodit|Smazat|Potvrdit|Ano", re.I)).first.click()
        expect(confirm).to_be_hidden()

    expect(rec_modal).to_be_hidden()
    expect(locators.track_hud(page)).to_be_hidden()
    assert session.read_idb_store("drafts") == []
    assert len(session.read_idb_store("tracks")) == 1, "Discarded draft must not create a saved track"


@test_case(
    area=AREA,
    tier=2,
    items=(11,),
    description="Denied iOS DeviceOrientation permission falls back cleanly to north-azimuth bearing without errors.",
)
def test_t2_a3_compass_ios_permission_denied_fallback(session: TestSession) -> None:
    session.context.add_init_script(
        """(() => {
            if (window.__compassMock) {
                window.__compassMock.mockPermission('denied');
            }
            window.__compassPermissionCalls = 0;
            if (typeof window.DeviceOrientationEvent !== 'undefined') {
                const origReq = window.DeviceOrientationEvent.requestPermission;
                Object.defineProperty(window.DeviceOrientationEvent, 'requestPermission', {
                    configurable: true,
                    value: async () => {
                        window.__compassPermissionCalls++;
                        return origReq ? await origReq() : 'denied';
                    }
                });
            }
        })();"""
    )
    page = _open_app_clean(session)
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    expect(locators.radar_panel(page)).to_be_visible()

    compass_btn = page.get_by_role("button", name=re.compile(r"Kompas", re.I))
    if compass_btn.count() > 0 and compass_btn.first.is_visible():
        compass_btn.first.click()
        page.wait_for_timeout(150)
        assert page.evaluate("() => window.__compassPermissionCalls") >= 1, (
            "Compass toggle button clicked but DeviceOrientationEvent.requestPermission() was never invoked"
        )

    # Emit GPS just south of Chlum - Sever (48.8180, 14.5620) -> Chlum - Sever is nearest (~0 deg North)
    page.locator("#btn-locate").click()
    session.emit_gps(48.8165, 14.5621, 5.0)
    page.wait_for_function("() => (document.querySelector('#radar-text')?.innerText || '').includes('Chlum')")
    page.wait_for_timeout(350)
    deg_south = _get_arrow_rotation_deg(page)
    assert not math.isnan(deg_south)
    assert abs(((deg_south + 180.0) % 360.0) - 180.0) < 30.0, (
        f"Expected ~0° north bearing toward Chlum - Sever from (48.8165, 14.5621), got {deg_south}"
    )

    # DeviceOrientation events while permission denied must not rotate radar arrow away from north azimuth
    session.emit_compass(170.0, absolute=True)
    page.wait_for_timeout(350)
    deg_after_denied = _get_arrow_rotation_deg(page)
    denied_shift = abs(((deg_after_denied - deg_south + 180.0) % 360.0) - 180.0)
    assert denied_shift < 15.0, (
        f"Denied DeviceOrientation permission must ignore compass events, shifted {denied_shift}° ({deg_south} -> {deg_after_denied})"
    )

    # Move GPS north of Chlum - Sever -> bearing flips ~180 deg (South)
    session.emit_gps(48.8200, 14.5621, 5.0)
    page.wait_for_timeout(350)
    deg_north = _get_arrow_rotation_deg(page)
    assert not math.isnan(deg_north)
    delta = abs(((deg_north - deg_south + 180.0) % 360.0) - 180.0)
    assert delta > 120.0, f"Expected north-azimuth radar fallback (~180° flip), got south={deg_south}, north={deg_north}"


@test_case(
    area=AREA,
    tier=2,
    items=(13,),
    description="GPX import rejects HTML/empty/1-pt/invalid-coord GPX cleanly and neutralizes XSS entities.",
)
def test_t2_a3_malformed_gpx_and_xss_rejection(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Zápisník").click()

    gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    if gpx_input.count() == 0:
        page.locator("#subtab-tracks").click()
        gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    assert gpx_input.count() >= 1

    for case_key in ("html_garbage", "empty_gpx", "one_point_track", "bad_coords"):
        xml_str = sample_data.MALFORMED_GPX_CASES[case_key]
        gpx_input.first.set_input_files(
            [sample_data.make_upload_file(f"{case_key}.gpx", xml_str.encode("utf-8"), "application/gpx+xml")]
        )
        page.wait_for_timeout(200)
        dlg = locators.open_dialog(page)
        if dlg.count() > 0 and dlg.is_visible():
            close_btn = dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít|Zrušit", re.I))
            if close_btn.count() > 0:
                close_btn.first.click()
            else:
                page.keyboard.press("Escape")
            expect(dlg).to_be_hidden()
        else:
            expect(locators.toast_shown(page)).to_be_visible()

        assert session.read_idb_store("tracks") == [], f"Malformed GPX {case_key} must not save tracks"
        assert session.read_local_storage("vltavinLovecFinds") in (None, []), (
            f"Malformed GPX {case_key} must not save finds"
        )
        assert session.native_dialogs == []

    # XSS GPX must neutralize script/img payloads without execution
    gpx_input.first.set_input_files(
        [sample_data.make_upload_file("xss.gpx", sample_data.XSS_GPX.encode("utf-8"), "application/gpx+xml")]
    )
    page.wait_for_timeout(200)
    dlg = locators.open_dialog(page)
    if dlg.count() > 0 and dlg.is_visible():
        imp_btn = dlg.get_by_role("button", name=re.compile(r"Importovat|Potvrdit|Uložit|Načíst", re.I))
        if imp_btn.count() > 0 and imp_btn.first.is_enabled():
            imp_btn.first.click()
        else:
            dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít|Zrušit", re.I)).first.click()
        expect(dlg).to_be_hidden()

    assert page.evaluate("() => window.__xss") is None
    assert session.native_dialogs == []
    assert page.locator("img[onerror], script:has-text('__xss')").count() == 0


@test_case(
    area=AREA,
    tier=2,
    items=(4, 9),
    description="Entering AOPK protected reserve during live GPS tracking triggers visible protected-zone warning & haptics.",
)
def test_t2_a3_gps_live_aopk_reserve_entry_warning(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()

    # Start in unprotected Chlum - Sever
    session.emit_gps(48.8180, 14.5620, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('1 b.')")
    page.wait_for_timeout(200)
    non_radar_txt = page.evaluate(
        """() => {
            const m = document.querySelector('#page-map');
            const r = document.querySelector('#radar-panel');
            const mt = m ? m.innerText.replace(r ? r.innerText : '', '') : '';
            return mt + ' ' + (document.querySelector('#toast.show')?.innerText || '');
        }"""
    )
    assert not re.search(r"AOPK|chráněn|rezervac|\bNPR\b|\bNPP\b", non_radar_txt, re.I)

    page.evaluate("() => { window.__vibrateLog = []; }")

    # Cross into NPR Čertova stěna-Luč (exclude #radar-panel so nearest site label doesn't false-match)
    session.emit_gps(48.6280, 14.2720, 6.0)
    page.wait_for_function(
        """() => {
            const m = document.querySelector('#page-map');
            const r = document.querySelector('#radar-panel');
            const mt = m ? m.innerText.replace(r ? r.innerText : '', '') : '';
            const tt = document.querySelector('#toast.show')?.innerText || '';
            return /AOPK|chráněn|rezervac|zákaz|\\bNPR\\b|\\bNPP\\b/i.test(mt + ' ' + tt);
        }"""
    )
    assert page.evaluate("() => window.__vibrateLog.length") >= 1, (
        "Entering AOPK protected reserve during tracking should trigger haptic feedback"
    )

    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()


@test_case(
    area=AREA,
    tier=2,
    items=(9,),
    description="Pause/Resume freezes elapsed expedition timer, skips GPS points while paused, and toggles Wake Lock accurately.",
)
def test_t2_a3_pause_resume_timer_accuracy_and_wakelock(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    assert page.evaluate("() => window.__wakeLockActive") is True
    expect(page.locator("#wakelock-badge")).to_be_visible()

    session.emit_gps(48.8180, 14.5620, 6.0)
    session.emit_gps(48.8186, 14.5625, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('2 b.')")
    page.wait_for_timeout(1200)

    # Pause expedition
    page.locator("#btn-track-pause").click()
    expect(page.locator("#track-hud-status")).to_contain_text("Pozastaveno")
    assert page.evaluate("() => window.__wakeLockActive") is False
    expect(page.locator("#wakelock-badge")).to_have_class(re.compile(r"\bhidden\b"))

    paused_time_txt = page.locator("#track-hud-time").inner_text()
    paused_sec = _parse_hud_seconds(paused_time_txt)
    dist_paused = page.locator("#track-hud-dist").inner_text()

    # Wait 2.1s while paused and emit spurious GPS point -> timer and points must stay frozen
    session.emit_gps(48.8205, 14.5650, 6.0)
    page.wait_for_timeout(2100)
    assert _parse_hud_seconds(page.locator("#track-hud-time").inner_text()) == paused_sec
    assert page.locator("#track-hud-dist").inner_text() == dist_paused

    # Resume expedition
    page.locator("#btn-track-pause").click()
    expect(page.locator("#track-hud-status")).to_contain_text("2 b.")
    assert page.evaluate("() => window.__wakeLockActive") is True
    expect(page.locator("#wakelock-badge")).to_be_visible()

    page.wait_for_function(
        """(prevSec) => {
            const txt = (document.querySelector('#track-hud-time')?.innerText || '').trim();
            const parts = txt.split(':').filter(p => /^\\d+$/.test(p)).map(Number);
            if (parts.length < 2) return false;
            const sec = parts.length === 2
                ? parts[0] * 60 + parts[1]
                : parts[0] * 3600 + parts[1] * 60 + parts[2];
            return sec > prevSec;
        }""",
        arg=paused_sec,
    )
    resumed_sec = _parse_hud_seconds(page.locator("#track-hud-time").inner_text())
    assert paused_sec < resumed_sec <= paused_sec + 4

    session.emit_gps(48.8200, 14.5635, 6.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")

    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()
    assert page.evaluate("() => window.__wakeLockActive") is False

    tracks = session.read_idb_store("tracks")
    assert len(tracks) == 1
    assert tracks[0]["durationSec"] <= 6, f"Paused time must not be counted in durationSec: {tracks[0]}"

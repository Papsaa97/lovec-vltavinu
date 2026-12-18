"""Tier 2 — Area A9: Custom Dialogs, Undo Expiry, Lightbox Wheel/Double-Tap & A11y/XSS Edge Tests (5 tests)."""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A9"


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


def _create_find(
    page: Page,
    *,
    name: str,
    weight: str,
    shape: str = "",
    note: str = "",
    photo: dict | None = None,
) -> None:
    if not page.locator("#page-map.active").is_visible():
        locators.nav_button(page, "Mapa").click()
        expect(page.locator("#map.leaflet-container")).to_be_visible()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill(name)
    dlg.locator("#find-weight").fill(weight)
    if shape:
        dlg.locator("#find-shape").fill(shape)
    if note:
        dlg.locator("#find-note").fill(note)
    if photo is not None:
        dlg.locator("#find-photo").set_input_files([photo])
        page.wait_for_timeout(150)
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()


def _get_lightbox_scale(page: Page) -> float:
    return float(
        page.evaluate(
            """() => {
                const img = document.querySelector('#lightbox-img');
                if (!img) return 1;
                const m = getComputedStyle(img).transform;
                if (!m || m === 'none') return 1;
                const match = m.match(/matrix\\(([^)]+)\\)/);
                if (!match) return 1;
                const nums = match[1].split(',').map(Number);
                return Math.hypot(nums[0], nums[1]);
            }"""
        )
    )


@test_case(
    area=AREA,
    tier=2,
    items=(43,),
    description="Open modal traps Tab/Shift+Tab focus inside modal, marks background inert, and restores focus on Escape.",
)
def test_t2_a9_modal_focus_trap_tab_shift_tab_and_escape_restore(session: TestSession) -> None:
    page = _open_app_clean(session)

    help_btn = page.locator("#btn-open-help")
    expect(help_btn).to_be_visible()
    help_btn.focus()
    page.keyboard.press("Enter")

    help_modal = page.locator("#help-modal.open")
    expect(help_modal).to_be_visible()

    # Background sections must be inert / aria-hidden while modal is open
    bg_inert = page.evaluate(
        "() => { const h = document.querySelector('#page-home'); return Boolean(h && (h.inert || h.getAttribute('aria-hidden') === 'true')); }"
    )
    assert bg_inert is True

    # Tab forward 8 times: focus must never escape #help-modal
    for step in range(8):
        inside = page.evaluate(
            "() => Boolean(document.activeElement && document.querySelector('#help-modal')?.contains(document.activeElement))"
        )
        assert inside is True, f"Focus escaped #help-modal on Tab step {step}"
        page.keyboard.press("Tab")

    # Shift+Tab backward 5 times: focus must wrap backward inside #help-modal
    for step in range(5):
        page.keyboard.press("Shift+Tab")
        inside = page.evaluate(
            "() => Boolean(document.activeElement && document.querySelector('#help-modal')?.contains(document.activeElement))"
        )
        assert inside is True, f"Focus escaped #help-modal on Shift+Tab step {step}"

    # Escape closes modal, clears background inert, and restores focus back to #btn-open-help
    page.keyboard.press("Escape")
    expect(help_modal).to_be_hidden()
    bg_inert_after = page.evaluate(
        "() => { const h = document.querySelector('#page-home'); return Boolean(h && (h.inert || h.getAttribute('aria-hidden') === 'true')); }"
    )
    assert bg_inert_after is False
    restored_id = page.evaluate("() => document.activeElement?.id || ''")
    assert restored_id == "btn-open-help", f"Expected focus restored to #btn-open-help, got {restored_id!r}"


@test_case(
    area=AREA,
    tier=2,
    items=(43,),
    description="Bottom nav manages aria-current='page' and Logbook tabs expose role='tab' & aria-selected with keyboard support.",
)
def test_t2_a9_keyboard_navigation_aria_current_and_tablist_roles(session: TestSession) -> None:
    page = _open_app_clean(session)

    # Initial Home active state
    expect(page.locator("#nav-home")).to_have_attribute("aria-current", "page")
    for other_id in ("#nav-map", "#nav-list", "#nav-logbook"):
        assert page.locator(other_id).get_attribute("aria-current") != "page"

    # Keyboard Enter on nav-logbook switches page and updates aria-current
    page.locator("#nav-logbook").focus()
    page.keyboard.press("Enter")
    expect(page.locator("#page-logbook.active")).to_be_visible()
    expect(page.locator("#nav-logbook")).to_have_attribute("aria-current", "page")
    assert page.locator("#nav-home").get_attribute("aria-current") != "page"

    # Verify role="tablist" and role="tab" + aria-selected on logbook subtabs
    tablist = page.locator("#page-logbook [role='tablist']")
    expect(tablist).to_be_visible()
    tabs = tablist.get_by_role("tab")
    expect(tabs).to_have_count(3)

    finds_tab = locators.logbook_subtab(page, "Nálezy")
    tracks_tab = locators.logbook_subtab(page, "Výpravy")
    stats_tab = locators.logbook_subtab(page, "Statistiky")
    expect(finds_tab).to_have_attribute("aria-selected", "true")
    expect(tracks_tab).to_have_attribute("aria-selected", "false")
    expect(stats_tab).to_have_attribute("aria-selected", "false")

    # Switch to Výpravy via keyboard ArrowRight (or Tab + Enter)
    finds_tab.focus()
    page.keyboard.press("ArrowRight")
    if tracks_tab.get_attribute("aria-selected") != "true":
        tracks_tab.focus()
        page.keyboard.press("Enter")
    expect(tracks_tab).to_have_attribute("aria-selected", "true")
    expect(finds_tab).to_have_attribute("aria-selected", "false")
    expect(page.locator("#logbook-section-tracks")).to_be_visible()

    # Switch to Statistiky via keyboard
    tracks_tab.focus()
    page.keyboard.press("ArrowRight")
    if stats_tab.get_attribute("aria-selected") != "true":
        stats_tab.focus()
        page.keyboard.press("Enter")
    expect(stats_tab).to_have_attribute("aria-selected", "true")
    expect(page.locator("#logbook-section-stats")).to_be_visible()


@test_case(
    area=AREA,
    tier=2,
    items=(33,),
    description="Letting the 5s Undo toast expire permanently commits deletion of find and its IDB photo across reload.",
)
def test_t2_a9_undo_expiration_commits_deletion_after_5s(session: TestSession) -> None:
    page = _open_app_clean(session)
    _create_find(
        page,
        name="Trvale smazaný nález",
        weight="11.1",
        photo=sample_data.make_upload_file("emerald.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
    )
    assert len(session.read_idb_store("photos")) == 1

    locators.nav_button(page, "Zápisník").click()
    page.locator("[data-find-action='delete']").first.click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    expect(toast.get_by_role("button", name=re.compile(r"Zpět", re.I))).to_be_visible()

    # Let 5s Undo window expire naturally without clicking Undo
    page.wait_for_timeout(5300)
    expect(toast).to_be_hidden()

    assert session.read_local_storage("vltavinLovecFinds") == []
    assert session.read_idb_store("photos") == [], "Committed delete must clean up orphaned photo Blob from IDB"

    page.reload(wait_until="networkidle")
    session.dismiss_startup_if_open()
    expect(page.locator("#total-finds-home")).to_have_text("0")
    assert session.read_local_storage("vltavinLovecFinds") == []


@test_case(
    area=AREA,
    tier=2,
    items=(38,),
    description="Lightbox supports mouse wheel zoom clamped to [1x..5x] and double-tap / dblclick toggle reset.",
)
def test_t2_a9_lightbox_wheel_zoom_and_double_tap_reset(session: TestSession) -> None:
    page = _open_app_clean(session)
    _create_find(
        page,
        name="Wheel zoom kus",
        weight="13.3",
        photo=sample_data.make_upload_file("emerald.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
    )

    locators.nav_button(page, "Zápisník").click()
    page.wait_for_function(
        "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && img.naturalWidth > 0; }"
    )
    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()

    area_box = lb.locator("#lightbox-touch-area").bounding_box()
    assert area_box is not None
    cx = area_box["x"] + area_box["width"] / 2
    cy = area_box["y"] + area_box["height"] / 2

    # Wheel zoom in -> scale increases > 1.2 and <= 5.0
    page.mouse.move(cx, cy)
    for _ in range(4):
        page.mouse.wheel(0, -150)
        page.wait_for_timeout(50)
    zoomed_scale = _get_lightbox_scale(page)
    assert 1.2 < zoomed_scale <= 5.05, f"Expected wheel zoom scale in (1.2, 5.0], got {zoomed_scale}"

    # Extreme wheel zoom in clamps cleanly <= 5.0
    for _ in range(15):
        page.mouse.wheel(0, -250)
    max_scale = _get_lightbox_scale(page)
    assert max_scale <= 5.05, f"Wheel zoom exceeded 5x max clamp: {max_scale}"

    # Wheel zoom out clamps cleanly >= 1.0
    for _ in range(20):
        page.mouse.wheel(0, 250)
    min_scale = _get_lightbox_scale(page)
    assert 0.99 <= min_scale <= 1.05, f"Wheel zoom out did not clamp to 1.0x: {min_scale}"

    # Double-tap / double-click toggles zoom up and resets cleanly back to 1.0x
    page.locator("#lightbox-img").dblclick()
    page.wait_for_timeout(320)
    page.wait_for_function(
        """() => {
            const img = document.querySelector('#lightbox-img');
            if (!img) return false;
            const m = getComputedStyle(img).transform;
            if (!m || m === 'none') return false;
            const match = m.match(/matrix\\(([^)]+)\\)/);
            if (!match) return false;
            const nums = match[1].split(',').map(Number);
            return Math.hypot(nums[0], nums[1]) > 1.3;
        }"""
    )
    after_dbl_1 = _get_lightbox_scale(page)
    assert after_dbl_1 > 1.3, f"Expected double-tap/dblclick to zoom in, got {after_dbl_1}"

    page.locator("#lightbox-img").dblclick()
    page.wait_for_timeout(320)
    page.wait_for_function(
        """() => {
            const img = document.querySelector('#lightbox-img');
            if (!img) return false;
            const m = getComputedStyle(img).transform;
            if (!m || m === 'none') return true;
            const match = m.match(/matrix\\(([^)]+)\\)/);
            if (!match) return true;
            const nums = match[1].split(',').map(Number);
            const s = Math.hypot(nums[0], nums[1]);
            return s >= 0.99 && s <= 1.05;
        }"""
    )
    after_dbl_2 = _get_lightbox_scale(page)
    assert 0.99 <= after_dbl_2 <= 1.05, f"Second double-tap/dblclick must reset scale to 1.0x, got {after_dbl_2}"


@test_case(
    area=AREA,
    tier=2,
    items=(33, 43),
    description="HTML/XSS payloads in user finds, private sites, and GPX imports are escaped across all views and GPX XML.",
)
def test_t2_a9_xss_escaping_in_finds_sites_and_gpx_cards(session: TestSession) -> None:
    page = _open_app_clean(session)

    # 1. XSS payload inside Find form
    _create_find(
        page,
        name='<img src=x onerror="window.__xss=10">',
        weight="9.2",
        shape='<svg onload="window.__xss=11">',
        note='<script>window.__xss=12</script>',
    )

    # 2. XSS payload inside Private Site form
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-new-site").click()
    sform = locators.site_form_modal(page)
    expect(sform).to_be_visible()
    sform.locator("#site-name").fill('<img src=x onerror="window.__xss=13">')
    sform.locator("#site-short").fill('<b>XSS</b><script>window.__xss=14</script>')
    sform.locator("#site-lat").fill("48.8700")
    sform.locator("#site-lng").fill("14.5300")
    sform.locator("#site-desc").fill('<iframe src="javascript:window.__xss=15"></iframe>')
    priv_cb = sform.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    sform.locator("#btn-save-site").click()
    expect(sform).to_be_hidden()

    # Open site detail modal for the XSS private site
    priv_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Soukrom|Moje místa", re.I))
    if priv_tab.count() == 0:
        priv_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Soukrom|Moje místa", re.I))
    if priv_tab.count() > 0 and priv_tab.first.is_visible():
        priv_tab.first.click()
    page.locator("#list-search-input").fill("onerror")
    page.locator("#sites-list-container [data-site-index]").first.click()
    smodal = locators.site_modal(page)
    expect(smodal).to_be_visible()
    expect(smodal).to_contain_text("<img src=x")
    smodal.locator("button[data-action='close-modals']").first.click()

    # 3. XSS GPX import
    locators.nav_button(page, "Zápisník").click()
    gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    if gpx_input.count() == 0:
        page.locator("#subtab-tracks").click()
        gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    if gpx_input.count() > 0:
        gpx_input.first.set_input_files(
            [sample_data.make_upload_file("xss.gpx", sample_data.XSS_GPX.encode("utf-8"), "application/gpx+xml")]
        )
        page.wait_for_timeout(150)
        dlg = locators.open_dialog(page)
        if dlg.count() > 0 and dlg.is_visible():
            imp_btn = dlg.get_by_role("button", name=re.compile(r"Importovat|Potvrdit|Uložit|Načíst", re.I))
            if imp_btn.count() > 0 and imp_btn.first.is_enabled():
                imp_btn.first.click()
            else:
                dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
            expect(dlg).to_be_hidden()

    page.locator("#subtab-finds").click()
    expect(page.locator("#logbook-list")).to_contain_text("<img src=x")
    page.locator("#subtab-stats").click()
    expect(page.locator("#stats-container")).to_be_visible()

    assert page.evaluate("() => window.__xss") is None
    assert session.native_dialogs == []
    assert page.locator("img[onerror], svg[onload], iframe[src*='javascript'], #logbook-list script, #sites-list-container script").count() == 0

    # Export GPX -> XML must remain valid and properly entity-escaped
    page.locator("#subtab-finds").click()
    with page.expect_download() as dl_ctx:
        page.locator("#btn-export-gpx").click()
    gpx_xml = Path(dl_ctx.value.path()).read_text(encoding="utf-8")
    root = ET.fromstring(gpx_xml)
    assert root.tag.endswith("gpx")
    assert "&lt;img src=x" in gpx_xml

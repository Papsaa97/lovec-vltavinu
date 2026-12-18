"""Tier 1 — Area A9: Custom Dialogs + 5s Undo, Sunlight Theme, Ergonomics/Haptics, Lightbox Pinch-Zoom & Smart Fixes (6 tests)."""

from __future__ import annotations

import math
import re
from pathlib import Path

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A9"


def _create_find(page: Page, name: str, weight: str, photo: dict | None = None) -> None:
    if not page.locator("#page-map.active").is_visible():
        locators.nav_button(page, "Mapa").click()
        expect(page.locator("#map.leaflet-container")).to_be_visible()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill(name)
    dlg.locator("#find-weight").fill(weight)
    if photo is not None:
        dlg.locator("#find-photo").set_input_files([photo])
        page.wait_for_timeout(150)
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()


def _relative_luminance(rgb_str: str) -> float:
    m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)", rgb_str)
    assert m is not None, f"Unexpected CSS color string: {rgb_str!r}"

    def _chan(val: int) -> float:
        s = val / 255.0
        return s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4

    r, g, b = _chan(int(m.group(1))), _chan(int(m.group(2))), _chan(int(m.group(3)))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


@test_case(
    area=AREA,
    tier=1,
    items=(33,),
    description="Custom #app-dialog-modal replaces native alert/confirm and 5s Undo toast restores deleted find.",
)
def test_t1_a9_custom_dialogs_zero_native_alerts_and_5s_undo_restore(session: TestSession) -> None:
    page = session.open_app()
    _create_find(page, "Smazatelný vltavín", "10.2")

    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).to_contain_text("Smazatelný vltavín")

    page.locator("[data-find-action='delete']").first.click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    assert session.native_dialogs == []

    confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()
    expect(page.locator("#logbook-list")).not_to_contain_text("Smazatelný vltavín")

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    undo_btn = toast.get_by_role("button", name=re.compile(r"Zpět", re.I))
    expect(undo_btn).to_be_visible()
    undo_btn.click()

    expect(page.locator("#logbook-list")).to_contain_text("Smazatelný vltavín")
    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds) == 1

    # Corrupt JSON import must use custom #app-dialog-modal, never native alert()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("broken.json", sample_data.CORRUPT_BROKEN_JSON.encode("utf-8"), "application/json")]
    )
    err_dlg = locators.app_dialog_modal(page)
    expect(err_dlg).to_be_visible()
    assert session.native_dialogs == []
    err_dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
    expect(err_dlg).to_be_hidden()


@test_case(
    area=AREA,
    tier=1,
    items=(43,),
    description="Saving finds increments non-blocking 'Nezálohováno X změn' badge without modal interruption and resets on export.",
)
def test_t1_a9_non_blocking_unsaved_badge_replaces_backup_modal(session: TestSession) -> None:
    page = session.open_app()
    _create_find(page, "Nový nález 1", "7.5")

    assert not locators.backup_prompt_modal(page).is_visible(), "#backup-prompt-modal must not interrupt workflow"

    badge_1 = page.get_by_text(re.compile(r"Nezálohováno\s+1\s+změn", re.I)).first
    expect(badge_1).to_be_visible()

    _create_find(page, "Nový nález 2", "8.5")
    assert not locators.backup_prompt_modal(page).is_visible()
    badge_2 = page.get_by_text(re.compile(r"Nezálohováno\s+2\s+změn", re.I)).first
    expect(badge_2).to_be_visible()

    locators.nav_button(page, "Zápisník").click()
    with page.expect_download():
        page.locator("#btn-export-full").click()

    expect(page.get_by_text(re.compile(r"Nezálohováno\s+[1-9]\d*\s+změn", re.I))).to_have_count(0)


@test_case(
    area=AREA,
    tier=1,
    items=(34,),
    description="Sunlight ('Přímé slunce') theme provides WCAG AAA contrast and thicker high-contrast map track strokes.",
)
def test_t1_a9_sunlight_high_contrast_theme_and_thick_map_strokes(session: TestSession) -> None:
    page = session.open_app()

    # Record a saved track so we can compare map track stroke widths
    locators.nav_button(page, "Mapa").click()
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 5.0)
    session.emit_gps(48.8195, 14.5635, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('2 b.')")
    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()

    # Ensure we cycle to Light first, measure track stroke
    locators.nav_button(page, "Domů").click()
    for _ in range(4):
        state_theme = page.evaluate(
            "() => ({ cls: document.documentElement.className, ds: document.documentElement.dataset.theme || '' })"
        )
        if "dark" not in state_theme["cls"] and "sunlight" not in state_theme["cls"] and state_theme["ds"] != "sunlight":
            break
        locators.theme_toggle_button(page).click()

    locators.nav_button(page, "Mapa").click()
    light_stroke = float(
        page.evaluate(
            """() => {
                const paths = [...document.querySelectorAll('#map svg path.leaflet-interactive')];
                return Math.max(0, ...paths.map(p => parseFloat(getComputedStyle(p).strokeWidth) || parseFloat(p.getAttribute('stroke-width') || '0')));
            }"""
        )
    )

    # Cycle until Sunlight ('Přímé slunce') is active
    locators.nav_button(page, "Domů").click()
    activated_sunlight = False
    for _ in range(5):
        locators.theme_toggle_button(page).click()
        is_sun = page.evaluate(
            "() => document.documentElement.classList.contains('sunlight') || document.documentElement.dataset.theme === 'sunlight'"
        )
        if is_sun:
            activated_sunlight = True
            break
    assert activated_sunlight, "Cycling #theme-toggle-btn never activated sunlight theme"

    colors = page.evaluate(
        """() => {
            const b = getComputedStyle(document.body);
            const h1 = document.querySelector('#page-home h1');
            const h1c = h1 ? getComputedStyle(h1).color : b.color;
            return { bg: b.backgroundColor, fg: b.color, h1fg: h1c };
        }"""
    )
    lum_bg = _relative_luminance(colors["bg"])
    lum_fg = _relative_luminance(colors["fg"])
    contrast = (max(lum_bg, lum_fg) + 0.05) / (min(lum_bg, lum_fg) + 0.05)
    assert lum_bg >= 0.90, f"Expected near-white background in sunlight theme, got {colors}"
    assert contrast >= 10.0, f"Expected high contrast >= 10:1 in sunlight theme, got {contrast:.2f} ({colors})"

    locators.nav_button(page, "Mapa").click()
    sunlight_stroke = float(
        page.evaluate(
            """() => {
                const paths = [...document.querySelectorAll('#map svg path.leaflet-interactive')];
                return Math.max(0, ...paths.map(p => parseFloat(getComputedStyle(p).strokeWidth) || parseFloat(p.getAttribute('stroke-width') || '0')));
            }"""
        )
    )
    assert sunlight_stroke >= 5.0 and sunlight_stroke > light_stroke, (
        f"Expected thicker track stroke in sunlight theme ({sunlight_stroke} vs light {light_stroke})"
    )


@test_case(
    area=AREA,
    tier=1,
    items=(35,),
    description="Mobile 390x844 positions map search in lower thumb zone without overlap and honors haptics vibrate toggle.",
)
def test_t1_a9_one_handed_ergonomics_and_haptic_vibrate_toggle(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    search_box = page.locator("#map-search").bounding_box()
    nav_box = locators.nav_bar(page).bounding_box()
    controls_box = page.locator(".map-controls").bounding_box()
    assert search_box is not None and nav_box is not None and controls_box is not None

    assert search_box["y"] >= 420, f"Map search must sit in lower thumb-reachable zone on 844px screen: {search_box}"
    assert search_box["y"] + search_box["height"] <= nav_box["y"] + 1, (
        f"Map search ({search_box}) overlaps bottom nav ({nav_box})"
    )
    assert controls_box["y"] + controls_box["height"] <= nav_box["y"] + 1, (
        f"Map controls ({controls_box}) overlap bottom nav ({nav_box})"
    )

    # Verify haptics fires on action when enabled
    page.evaluate("() => { window.__vibrateLog = []; }")
    _create_find(page, "Haptický nález 1", "5.5")
    vib_count = page.evaluate("() => window.__vibrateLog.length")
    assert vib_count >= 1, "Expected navigator.vibrate() call when saving find with haptics enabled"

    # Disable haptics in Settings and confirm no vibrate calls occur
    locators.nav_button(page, "Domů").click()
    settings_btn = page.get_by_role("button", name=re.compile(r"Nastavení|Haptik|Zabezpečení", re.I)).first
    expect(settings_btn).to_be_visible()
    settings_btn.click()

    settings_dlg = locators.open_dialog(page)
    expect(settings_dlg).to_be_visible()
    haptics_cb = settings_dlg.get_by_role("checkbox", name=re.compile(r"Hapti|Vibrac", re.I))
    if haptics_cb.count() == 0:
        haptics_cb = settings_dlg.get_by_role("switch", name=re.compile(r"Hapti|Vibrac", re.I))
    expect(haptics_cb.first).to_be_visible()
    if haptics_cb.first.is_checked():
        haptics_cb.first.uncheck()
    else:
        haptics_cb.first.click()
    page.keyboard.press("Escape")
    expect(settings_dlg).to_be_hidden()

    page.evaluate("() => { window.__vibrateLog = []; }")
    _create_find(page, "Tichý nález 2", "6.5")
    assert page.evaluate("() => window.__vibrateLog.length") == 0


@test_case(
    area=AREA,
    tier=1,
    items=(38,),
    description="Lightbox supports 2-finger Pointer Events pinch-to-zoom, pan while zoomed, and .zoomed button toggle.",
)
def test_t1_a9_lightbox_two_finger_pinch_zoom_pan_and_button_compat(session: TestSession) -> None:
    page = session.open_app()
    _create_find(
        page,
        "Pinch vltavín",
        "12.0",
        sample_data.make_upload_file("emerald.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
    )

    locators.nav_button(page, "Zápisník").click()
    page.wait_for_function(
        "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && img.naturalWidth > 0; }"
    )
    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()

    # Existing 2x button toggle compatibility
    lb.locator("#btn-lightbox-zoom").click()
    assert lb.locator("#lightbox-img").evaluate("el => el.classList.contains('zoomed')") is True
    lb.locator("#btn-lightbox-zoom").click()
    assert lb.locator("#lightbox-img").evaluate("el => el.classList.contains('zoomed')") is False

    # 2-finger PointerEvent pinch-out gesture
    area_box = lb.locator("#lightbox-touch-area").bounding_box()
    assert area_box is not None
    cx = area_box["x"] + area_box["width"] / 2
    cy = area_box["y"] + area_box["height"] / 2

    page.evaluate(
        """([cx, cy]) => {
            const area = document.querySelector('#lightbox-touch-area');
            if (!area) throw new Error('Missing #lightbox-touch-area');
            const fire = (type, id, x, y) => {
                area.dispatchEvent(new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId: id,
                    pointerType: 'touch',
                    clientX: x,
                    clientY: y,
                    isPrimary: id === 1
                }));
            };
            fire('pointerdown', 1, cx - 20, cy);
            fire('pointerdown', 2, cx + 20, cy);
            for (const d of [40, 65, 90]) {
                fire('pointermove', 1, cx - d, cy);
                fire('pointermove', 2, cx + d, cy);
            }
            fire('pointerup', 1, cx - 90, cy);
            fire('pointerup', 2, cx + 90, cy);
        }""",
        [cx, cy],
    )

    tr_after_pinch = page.evaluate(
        """() => {
            const img = document.querySelector('#lightbox-img');
            const m = getComputedStyle(img).transform;
            if (!m || m === 'none') return { scale: 1, tx: 0, ty: 0 };
            const nums = m.match(/matrix\\(([^)]+)\\)/)[1].split(',').map(Number);
            return { scale: Math.hypot(nums[0], nums[1]), tx: nums[4], ty: nums[5] };
        }"""
    )
    assert tr_after_pinch["scale"] > 1.5, f"Expected pinch-zoom scale > 1.5, got {tr_after_pinch}"

    # Single-finger pan while zoomed
    page.evaluate(
        """([cx, cy]) => {
            const area = document.querySelector('#lightbox-touch-area');
            const fire = (type, x, y) => {
                area.dispatchEvent(new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId: 3,
                    pointerType: 'touch',
                    clientX: x,
                    clientY: y,
                    isPrimary: true
                }));
            };
            fire('pointerdown', cx, cy);
            fire('pointermove', cx + 45, cy + 30);
            fire('pointerup', cx + 45, cy + 30);
        }""",
        [cx, cy],
    )
    tr_after_pan = page.evaluate(
        """() => {
            const img = document.querySelector('#lightbox-img');
            const m = getComputedStyle(img).transform;
            if (!m || m === 'none') return { scale: 1, tx: 0, ty: 0 };
            const nums = m.match(/matrix\\(([^)]+)\\)/)[1].split(',').map(Number);
            return { scale: Math.hypot(nums[0], nums[1]), tx: nums[4], ty: nums[5] };
        }"""
    )
    assert math.hypot(
        tr_after_pan["tx"] - tr_after_pinch["tx"],
        tr_after_pan["ty"] - tr_after_pinch["ty"],
    ) > 10.0, f"Expected pan translation update while zoomed: before={tr_after_pinch}, after={tr_after_pan}"
    expect(lb).to_be_visible()


@test_case(
    area=AREA,
    tier=1,
    items=(43,),
    description="Strict import rejects empty [] / {finds:[]} / all-corrupt payloads via custom dialog without wiping user data.",
)
def test_t1_a9_strict_import_rejects_empty_and_all_corrupt_without_wipe(session: TestSession) -> None:
    page = session.open_app()
    _create_find(page, "Nedotknutelný nález", "14.2")

    locators.nav_button(page, "Zápisník").click()

    for label, payload in (
        ("empty_array.json", sample_data.EMPTY_ARRAY_JSON),
        ("empty_finds.json", sample_data.EMPTY_FINDS_OBJECT_JSON),
        ("all_corrupt.json", sample_data.ALL_CORRUPT_FINDS_JSON),
    ):
        page.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file(label, payload.encode("utf-8"), "application/json")]
        )
        dlg = locators.app_dialog_modal(page)
        expect(dlg).to_be_visible()
        assert session.native_dialogs == []
        dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
        expect(dlg).to_be_hidden()

        finds = session.read_local_storage("vltavinLovecFinds")
        assert isinstance(finds, list) and len(finds) == 1, f"Import {label} wiped finds: {finds}"
        expect(page.locator("#logbook-list")).to_contain_text("Nedotknutelný nález")

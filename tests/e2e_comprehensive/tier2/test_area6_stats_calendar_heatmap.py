"""Tier 2 — Area A6: Extended Statistics, Activity Calendar & Heatmap Edge Cases (5 tests)."""

from __future__ import annotations

import json
import re
from datetime import datetime

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A6"


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


def _import_json_backup(page: Page, payload_obj: dict) -> None:
    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [
            sample_data.make_upload_file(
                "stats_t2_backup.json",
                json.dumps(payload_obj, ensure_ascii=False).encode("utf-8"),
                "application/json",
            )
        ]
    )
    dlg = locators.open_dialog(page)
    if dlg.count() > 0 and dlg.is_visible():
        dlg.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(dlg).to_be_hidden()


def _sample_heatmap_canvas(page: Page) -> dict:
    return page.evaluate(
        """() => {
            const canvases = [...document.querySelectorAll('#map canvas.heatmap-canvas, #map .leaflet-heatmap-pane canvas, #map canvas')];
            let best = { nonZero: 0, cx: 0, cy: 0, count: canvases.length };
            for (const c of canvases) {
                if (c.width <= 0 || c.height <= 0) continue;
                const st = getComputedStyle(c);
                if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
                const ctx = c.getContext('2d');
                if (!ctx) continue;
                const data = ctx.getImageData(0, 0, c.width, c.height).data;
                let nz = 0, sx = 0, sy = 0;
                for (let y = 0; y < c.height; y += 2) {
                    for (let x = 0; x < c.width; x += 2) {
                        const a = data[(y * c.width + x) * 4 + 3];
                        if (a > 0) {
                            nz++;
                            sx += x;
                            sy += y;
                        }
                    }
                }
                if (nz > best.nonZero) {
                    best = { nonZero: nz, cx: sx / nz, cy: sy / nz, count: canvases.length };
                }
            }
            return best;
        }"""
    )


@test_case(
    area=AREA,
    tier=2,
    items=(22,),
    description="Heatmap Canvas layer redraws accurately on map pan & zoom and clears when panned out of find bounds.",
)
def test_t2_a6_heatmap_tracks_pan_and_zoom_updates(session: TestSession) -> None:
    page = _open_app_clean(session)
    backup = sample_data.build_v4_backup_obj()
    backup["finds"].extend(
        [
            {"id": 1710000001100, "date": "10.11.2026", "lat": 48.8185, "lng": 14.5625, "customName": "H2", "weight": "6.0"},
            {"id": 1710000001200, "date": "10.11.2026", "lat": 48.8188, "lng": 14.5629, "customName": "H3", "weight": "9.0"},
        ]
    )
    _import_json_backup(page, backup)

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    locators.site_modal(page).locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    sheet.get_by_role("checkbox", name=re.compile(r"Heatmap|Hustota", re.I)).check()
    close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
    if close_btn.count() > 0:
        close_btn.first.click()
    else:
        page.keyboard.press("Escape")
    expect(sheet).to_be_hidden()

    page.wait_for_function(
        """() => {
            const canvases = [...document.querySelectorAll('#map canvas')];
            return canvases.some(c => {
                if (c.width <= 0 || c.height <= 0) return false;
                const ctx = c.getContext('2d');
                if (!ctx) return false;
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
                return false;
            });
        }"""
    )
    before = _sample_heatmap_canvas(page)
    assert before["nonZero"] > 0

    # Pan map significantly -> heatmap centroid must shift with map projection
    box = page.locator("#map").bounding_box()
    assert box is not None
    sx = box["x"] + box["width"] * 0.5
    sy = box["y"] + box["height"] * 0.5
    page.mouse.move(sx, sy)
    page.mouse.down()
    page.mouse.move(sx + 100, sy + 75, steps=6)
    page.mouse.up()
    page.wait_for_timeout(300)

    after_pan = _sample_heatmap_canvas(page)
    assert after_pan["nonZero"] > 0
    shift = ((after_pan["cx"] - before["cx"]) ** 2 + (after_pan["cy"] - before["cy"]) ** 2) ** 0.5
    assert shift > 15.0, f"Heatmap canvas did not follow map pan: before={before}, after={after_pan}"

    # Zoom out twice -> heatmap redraws cleanly
    page.mouse.click(sx, sy)
    page.keyboard.press("-")
    page.wait_for_timeout(120)
    page.keyboard.press("-")
    page.wait_for_timeout(250)
    after_zoom = _sample_heatmap_canvas(page)
    assert after_zoom["nonZero"] > 0

    # Jump far away to Dukovany (Morava) -> South Bohemia finds leave viewport, heatmap clears
    page.locator("#map-search").fill("Dukovany")
    page.wait_for_function("() => (document.querySelector('#radar-text')?.innerText || '').includes('Dukovany')")
    page.wait_for_timeout(300)
    far_away = _sample_heatmap_canvas(page)
    assert far_away["nonZero"] == 0, f"Expected empty heatmap pixels far from Chlum finds: {far_away}"


@test_case(
    area=AREA,
    tier=2,
    items=(22,),
    description="Statistics cleanly exclude unweighted, text, and negative-weight finds from total/average weight without NaN.",
)
def test_t2_a6_stats_exclude_invalid_or_unweighted_finds_cleanly(session: TestSession) -> None:
    page = _open_app_clean(session)
    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {"id": 1710000001001, "date": "10.11.2026", "lat": 48.818, "lng": 14.562, "customName": "Zvážený kus", "weight": "12.0", "nearestSite": "Chlum - Sever"},
            {"id": 1710000001002, "date": "10.11.2026", "lat": 48.818, "lng": 14.562, "customName": "Bez váhy", "weight": "", "nearestSite": "Chlum - Sever"},
            {"id": 1710000001003, "date": "10.11.2026", "lat": 48.818, "lng": 14.562, "customName": "Textová váha", "weight": "neznámá", "nearestSite": "Chlum - Sever"},
            {"id": 1710000001004, "date": "10.11.2026", "lat": 48.818, "lng": 14.562, "customName": "Záporná váha", "weight": "-3.5", "nearestSite": "Chlum - Sever"},
        ],
    }
    _import_json_backup(page, backup)

    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()
    txt = stats.inner_text()

    assert "4 ks" in txt, f"Expected all 4 finds counted in totalCount: {txt}"
    assert re.search(r"12([.,]0+)?\s*g", txt), f"Expected total & average weight 12 g: {txt}"
    assert "8.5" not in txt and "3 g" not in txt, f"Invalid/unweighted finds skewed stats: {txt}"
    assert "NaN" not in txt and "Infinity" not in txt and "undefined" not in txt


@test_case(
    area=AREA,
    tier=2,
    items=(22,),
    description="Activity calendar / statistics support navigating months or filtering by year across multi-year records.",
)
def test_t2_a6_activity_calendar_month_navigation_or_year_filter(session: TestSession) -> None:
    page = _open_app_clean(session)
    now = datetime.now()
    today_ts = int(now.timestamp() * 1000)
    today_str = f"{now.day}.{now.month}.{now.year}"

    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {
                "id": 1747300000000,  # 2025-05-15
                "date": "15.05.2025",
                "lat": 48.818,
                "lng": 14.562,
                "customName": "Květnový 2025",
                "weight": "10.0",
                "nearestSite": "Chlum - Sever",
            },
            {
                "id": today_ts,
                "date": today_str,
                "lat": 48.818,
                "lng": 14.562,
                "customName": "Aktuální nález",
                "weight": "14.0",
                "nearestSite": "Chlum - Sever",
            },
        ],
    }
    _import_json_backup(page, backup)

    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()

    # Locate calendar month navigation controls or year filter controls inside #stats-container
    cal_prev = stats.locator("[data-cal-prev], button[aria-label*='Předchozí'], button:has-text('‹'), button:has-text('←'), button:has-text('<')").first
    year_sel = stats.locator("select").filter(has=page.locator("option", has_text="2025")).first
    year_btn = stats.get_by_role("button", name=re.compile(r"^2025$"))

    interacted = False
    if year_sel.count() > 0 and year_sel.is_visible():
        year_sel.select_option(label="2025")
        interacted = True
        expect(stats).to_contain_text("2025")
        expect(stats).to_contain_text("10")
    elif year_btn.count() > 0 and year_btn.first.is_visible():
        year_btn.first.click()
        interacted = True
        expect(stats).to_contain_text("2025")
        expect(stats).to_contain_text("10")
    elif cal_prev.count() > 0 and cal_prev.is_visible():
        before_cal_txt = stats.inner_text()
        cal_prev.click()
        page.wait_for_timeout(120)
        after_cal_txt = stats.inner_text()
        assert after_cal_txt != before_cal_txt, "Clicking calendar previous-month button did not update month view"
        interacted = True

    assert interacted is True, f"Expected month navigation or year filter control in #stats-container:\n{stats.inner_text()}"


@test_case(
    area=AREA,
    tier=2,
    items=(22,),
    description="Statistics KPIs and record specimen refresh live immediately after adding or deleting a find.",
)
def test_t2_a6_stats_refresh_live_after_adding_or_deleting_find(session: TestSession) -> None:
    page = _open_app_clean(session)

    # Add Find 1 (10g)
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("První statistický")
    dlg.locator("#find-weight").fill("10.0")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_contain_text("1 ks")
    expect(stats).to_contain_text("10 g")
    expect(stats).to_contain_text("První statistický")

    # Add Find 2 (20g) -> totals become 2 ks / 30 g / avg 15 g / record "Druhý statistický"
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Druhý statistický")
    dlg.locator("#find-weight").fill("20.0")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    expect(stats).to_contain_text("2 ks")
    expect(stats).to_contain_text("30 g")
    expect(stats).to_contain_text("15 g")
    expect(stats).to_contain_text("Druhý statistický")

    # Delete "Druhý statistický" -> stats immediately revert to 1 ks / 10 g / "První statistický"
    page.locator("#subtab-finds").click()
    druhy_card = page.locator("#logbook-list > div").filter(has_text="Druhý statistický").first
    druhy_card.locator("[data-find-action='delete']").click()
    confirm = locators.app_dialog_modal(page)
    expect(confirm).to_be_visible()
    confirm.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(confirm).to_be_hidden()

    page.locator("#subtab-stats").click()
    expect(stats).to_contain_text("1 ks")
    expect(stats).to_contain_text("10 g")
    expect(stats).to_contain_text("První statistický")
    expect(stats).not_to_contain_text("Druhý statistický")


@test_case(
    area=AREA,
    tier=2,
    items=(22, 34),
    description="Heatmap Canvas remains visible and un-inverted in both Dark and Sunlight high-contrast themes.",
)
def test_t2_a6_heatmap_dark_and_sunlight_visibility(session: TestSession) -> None:
    page = _open_app_clean(session)
    backup = sample_data.build_v4_backup_obj()
    backup["finds"].append(
        {"id": 1710000001100, "date": "10.11.2026", "lat": 48.8184, "lng": 14.5624, "customName": "H2", "weight": "8.0"}
    )
    _import_json_backup(page, backup)

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    locators.site_modal(page).locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(200)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("checkbox", name=re.compile(r"Heatmap|Hustota", re.I)).check()
    close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
    if close_btn.count() > 0:
        close_btn.first.click()
    else:
        page.keyboard.press("Escape")
    expect(sheet).to_be_hidden()

    # Activate Dark and Sunlight themes and verify heatmap canvas renders visibly in both
    for target_theme in ("dark", "sunlight"):
        locators.nav_button(page, "Domů").click()
        found = False
        for _ in range(5):
            is_active = page.evaluate(
                "(t) => document.documentElement.classList.contains(t) || document.documentElement.dataset.theme === t",
                target_theme,
            )
            if is_active:
                found = True
                break
            locators.theme_toggle_button(page).click()
        assert found is True, f"Could not cycle to {target_theme} theme"

        locators.nav_button(page, "Mapa").click()
        page.wait_for_timeout(250)
        stats = _sample_heatmap_canvas(page)
        assert stats["nonZero"] > 0, f"Heatmap canvas invisible in {target_theme} theme: {stats}"
        filter_val = page.evaluate(
            """() => {
                const c = document.querySelector('#map canvas.heatmap-canvas, #map .leaflet-heatmap-pane canvas, #map canvas');
                return c ? getComputedStyle(c).filter : '';
            }"""
        )
        assert "invert" not in (filter_val or ""), f"Heatmap canvas must not be CSS-inverted in {target_theme}: {filter_val}"

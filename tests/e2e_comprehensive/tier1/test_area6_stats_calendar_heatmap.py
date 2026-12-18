"""Tier 1 — Area A6: Extended Statistics, Activity Calendar & Density Heatmap (6 tests)."""

from __future__ import annotations

import json
import re
from datetime import datetime

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A6"


def _import_json_backup(page: Page, payload_obj: dict) -> None:
    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [
            sample_data.make_upload_file(
                "stats_backup.json",
                json.dumps(payload_obj, ensure_ascii=False).encode("utf-8"),
                "application/json",
            )
        ]
    )
    dlg = locators.open_dialog(page)
    if dlg.count() > 0 and dlg.is_visible():
        dlg.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(dlg).to_be_hidden()


@test_case(
    area=AREA,
    tier=1,
    items=(22,),
    description="Extended statistics calculate g/km, ks/výprava, km/nález, and total field time accurately.",
)
def test_t1_a6_efficiency_kpis_g_per_km_and_pcs_per_trip(session: TestSession) -> None:
    page = session.open_app()
    backup = sample_data.build_v4_backup_obj()
    # 16.8g + 7.2g = 24.0g across 1 track of 2400 m (2.4 km) and 1800 s (0.5 h / 30 min)
    backup["finds"].append(
        {
            "id": 1710000001500,
            "date": "10.11.2026",
            "lat": 48.8190,
            "lng": 14.5630,
            "customName": "Druhý v4 kus",
            "weight": "7.2",
            "state": "Celotvar",
            "color": "Lahvově zelená",
            "nearestSite": "Chlum - Sever",
            "trackId": backup["tracks"][0]["id"],
            "hasPhoto": False,
        }
    )
    _import_json_backup(page, backup)

    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()
    txt = stats.inner_text()

    assert re.search(r"10([.,]0+)?\s*g/km", txt, re.I), f"Expected 10 g/km efficiency KPI in stats:\n{txt}"
    assert re.search(r"2([.,]0+)?\s*ks/výprav", txt, re.I), f"Expected 2 ks/výprava KPI in stats:\n{txt}"
    assert re.search(r"1[.,]2\s*km/nález", txt, re.I), f"Expected 1.2 km/nález KPI in stats:\n{txt}"
    assert re.search(r"30\s*min|0[.,]5\s*h|30:00", txt, re.I), f"Expected 30 min / 0.5 h / 30:00 duration KPI in stats:\n{txt}"


@test_case(
    area=AREA,
    tier=1,
    items=(22,),
    description="Statistics render monthly and yearly breakdown charts with visible bars across multiple years.",
)
def test_t1_a6_monthly_and_yearly_charts_rendering(session: TestSession) -> None:
    page = session.open_app()
    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {
                "id": 1760520000000,  # 2025-10-15
                "date": "15.10.2025",
                "lat": 48.818,
                "lng": 14.562,
                "customName": "Kus 2025 říjen",
                "weight": "9.0",
                "nearestSite": "Chlum - Sever",
            },
            {
                "id": 1763630000000,  # 2025-11-20
                "date": "20.11.2025",
                "lat": 48.818,
                "lng": 14.562,
                "customName": "Kus 2025 listopad",
                "weight": "11.0",
                "nearestSite": "Chlum - Sever",
            },
            {
                "id": 1794300000000,  # 2026-11-10
                "date": "10.11.2026",
                "lat": 48.818,
                "lng": 14.562,
                "customName": "Kus 2026 listopad",
                "weight": "14.5",
                "nearestSite": "Chlum - Sever",
            },
        ],
    }
    _import_json_backup(page, backup)

    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()
    txt = stats.inner_text()

    assert "2025" in txt and "2026" in txt, f"Expected both 2025 and 2026 in yearly chart:\n{txt}"
    assert re.search(r"Měsíč|Roč|Rok", txt, re.I), f"Expected monthly/yearly chart headings:\n{txt}"

    chart_bars = page.evaluate(
        """() => {
            const container = document.querySelector('#stats-container');
            if (!container) return 0;
            const els = [...container.querySelectorAll('.stat-bar-fill, svg rect, [data-chart-bar]')];
            return els.filter(el => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
            }).length;
        }"""
    )
    assert chart_bars >= 3, f"Expected rendered non-zero chart bars, got {chart_bars}"


@test_case(
    area=AREA,
    tier=1,
    items=(22,),
    description="Top sites leaderboard ranks sites by find count and weight ('Chlum - Sever' above 'Besednice - Ježkovna').",
)
def test_t1_a6_top_sites_leaderboard_ranking(session: TestSession) -> None:
    page = session.open_app()
    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {
                "id": 1710000001001,
                "date": "10.11.2026",
                "lat": 48.818,
                "lng": 14.562,
                "customName": "Chlum 1",
                "weight": "10.0",
                "nearestSite": "Chlum - Sever",
            },
            {
                "id": 1710000001002,
                "date": "11.11.2026",
                "lat": 48.8182,
                "lng": 14.5622,
                "customName": "Chlum 2",
                "weight": "15.0",
                "nearestSite": "Chlum - Sever",
            },
            {
                "id": 1710000001003,
                "date": "12.11.2026",
                "lat": 48.7945,
                "lng": 14.5530,
                "customName": "Besednice 1",
                "weight": "8.0",
                "nearestSite": "Besednice - Ježkovna",
            },
        ],
    }
    _import_json_backup(page, backup)

    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()

    leaderboard_text = page.evaluate(
        """() => {
            const container = document.querySelector('#stats-container');
            if (!container) return '';
            const cards = [...container.querySelectorAll('.surface-card, section, div')];
            for (const c of cards) {
                const t = c.innerText || '';
                if (/Nejúspěšnější lokality|Žebříček lokalit|Top lokality/i.test(t) && t.includes('Chlum - Sever')) {
                    return t;
                }
            }
            return '';
        }"""
    )
    assert leaderboard_text, f"Top sites leaderboard section missing from stats:\n{stats.inner_text()}"
    pos_chlum = leaderboard_text.find("Chlum - Sever")
    pos_besed = leaderboard_text.find("Besednice - Ježkovna")
    assert 0 <= pos_chlum < pos_besed, f"Expected Chlum - Sever ranked above Besednice - Ježkovna:\n{leaderboard_text}"
    assert "25" in leaderboard_text and "2" in leaderboard_text


@test_case(
    area=AREA,
    tier=1,
    items=(22,),
    description="Activity calendar highlights field days containing logged finds or tracks.",
)
def test_t1_a6_activity_calendar_highlights_field_days(session: TestSession) -> None:
    page = session.open_app()
    now = datetime.now()
    today_ts = int(now.timestamp() * 1000)
    today_str = f"{now.day}.{now.month}.{now.year}"
    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {
                "id": today_ts,
                "date": today_str,
                "lat": 48.818,
                "lng": 14.562,
                "customName": "Dnešní nález",
                "weight": "12.0",
                "nearestSite": "Chlum - Sever",
            }
        ],
        "tracks": [
            {
                "id": today_ts - 600_000,
                "name": "Dnešní výprava",
                "date": today_str,
                "startedAt": today_ts - 600_000,
                "endedAt": today_ts,
                "durationSec": 600,
                "distanceM": 950,
                "nearestSite": "Chlum - Sever",
                "findsCount": 1,
                "visibleOnMap": True,
                "points": [[48.8180, 14.5620, today_ts - 600_000], [48.8190, 14.5630, today_ts]],
            }
        ],
    }
    _import_json_backup(page, backup)

    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()

    cal_info = page.evaluate(
        """(todayDay) => {
            const container = document.querySelector('#stats-container');
            if (!container) return null;
            const sections = [...container.querySelectorAll('.surface-card, section, div')];
            const cal = sections.find(el => /Kalendář/i.test(el.innerText || '') && el.querySelectorAll('[data-cal-day], [data-date], .cal-day, td, button, span').length >= 14);
            if (!cal) return null;
            const cells = [...cal.querySelectorAll('[data-cal-day], [data-date], .cal-day, td, button, div, span')]
                .filter(el => /^\\d{1,2}$/.test((el.textContent || '').trim()));
            const bgColors = new Set(cells.map(el => getComputedStyle(el).backgroundColor));
            const activeCells = cells.filter(el =>
                el.dataset.active === 'true' ||
                Number(el.dataset.count || '0') > 0 ||
                /active|has-activity|emerald/i.test(el.className || '')
            );
            return {
                totalDayCells: cells.length,
                distinctBgCount: bgColors.size,
                activeDays: activeCells.map(el => (el.textContent || '').trim()),
                todayStr: String(todayDay)
            };
        }""",
        now.day,
    )
    assert cal_info is not None, f"Activity calendar not rendered in #stats-container:\n{stats.inner_text()}"
    assert cal_info["totalDayCells"] >= 28, f"Expected full month day cells, got {cal_info}"
    assert cal_info["distinctBgCount"] >= 2 or len(cal_info["activeDays"]) >= 1, (
        f"Expected active field day highlighted differently from inactive days: {cal_info}"
    )


@test_case(
    area=AREA,
    tier=1,
    items=(22,),
    description="Density heatmap Canvas layer renders non-empty pixels for user finds and toggles off via Layer Sheet.",
)
def test_t1_a6_density_heatmap_canvas_renders_and_toggles(session: TestSession) -> None:
    page = session.open_app()
    backup = sample_data.build_v4_backup_obj()
    backup["finds"].extend(
        [
            {"id": 1710000001100, "date": "10.11.2026", "lat": 48.8185, "lng": 14.5625, "customName": "H2", "weight": "5.0"},
            {"id": 1710000001200, "date": "10.11.2026", "lat": 48.8183, "lng": 14.5622, "customName": "H3", "weight": "9.0"},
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
    hm_cb = sheet.get_by_role("checkbox", name=re.compile(r"Heatmap|Hustota", re.I))
    hm_cb.check()
    expect(hm_cb).to_be_checked()

    close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
    if close_btn.count() > 0:
        close_btn.first.click()
    else:
        page.keyboard.press("Escape")

    page.wait_for_function(
        """() => {
            const canvases = [...document.querySelectorAll('#map canvas')];
            return canvases.some(c => {
                if (c.width <= 0 || c.height <= 0) return false;
                const ctx = c.getContext('2d');
                if (!ctx) return false;
                const data = ctx.getImageData(0, 0, c.width, c.height).data;
                for (let i = 3; i < data.length; i += 4) {
                    if (data[i] > 0) return true;
                }
                return false;
            });
        }"""
    )

    # Toggle heatmap off
    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    hm_cb.uncheck()
    expect(hm_cb).not_to_be_checked()
    if close_btn.count() > 0:
        close_btn.first.click()
    else:
        page.keyboard.press("Escape")

    page.wait_for_function(
        """() => {
            const canvases = [...document.querySelectorAll('#map canvas.heatmap-canvas, #map .leaflet-heatmap-pane canvas, #map canvas')];
            return canvases.every(c => {
                const st = getComputedStyle(c);
                if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return true;
                const ctx = c.getContext('2d');
                if (!ctx || c.width === 0 || c.height === 0) return true;
                const data = ctx.getImageData(0, 0, c.width, c.height).data;
                for (let i = 3; i < data.length; i += 4) {
                    if (data[i] > 0) return false;
                }
                return true;
            });
        }"""
    )


@test_case(
    area=AREA,
    tier=1,
    items=(22,),
    description="Empty collection and zero-distance expeditions render Statistics cleanly with zero NaN/Infinity.",
)
def test_t1_a6_stats_empty_and_zero_distance_safe_division(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()
    empty_txt = stats.inner_text()
    assert "NaN" not in empty_txt and "Infinity" not in empty_txt and "undefined" not in empty_txt

    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {
                "id": 1710000001001,
                "date": "10.11.2026",
                "lat": 48.818,
                "lng": 14.562,
                "customName": "Nález bez trasy",
                "weight": "10.0",
                "nearestSite": "Chlum - Sever",
            }
        ],
        "tracks": [
            {
                "id": 1710000002001,
                "name": "Nulová výprava",
                "date": "10.11.2026",
                "startedAt": 1710000002001,
                "endedAt": 1710000002001,
                "durationSec": 0,
                "distanceM": 0,
                "nearestSite": "Chlum - Sever",
                "findsCount": 1,
                "visibleOnMap": True,
                "points": [[48.8180, 14.5620], [48.8180, 14.5620]],
            }
        ],
    }
    _import_json_backup(page, backup)
    page.locator("#subtab-stats").click()
    expect(stats).to_be_visible()
    txt = stats.inner_text()
    assert "10" in txt
    assert re.search(r"g/km", txt, re.I), f"Expected safe g/km KPI on zero-distance track:\n{txt}"
    assert re.search(r"ks/výprav", txt, re.I), f"Expected ks/výprava KPI on zero-distance track:\n{txt}"
    assert "NaN" not in txt and "Infinity" not in txt and "undefined" not in txt

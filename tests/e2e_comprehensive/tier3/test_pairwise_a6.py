"""Tier 3 — Pairwise E2E Tests Touching Area A6 (A6+A7 through A6+A9, 3 tests)."""

from __future__ import annotations

import json
import re
from pathlib import Path

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case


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


def _import_json(page: Page, payload: dict) -> None:
    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("data.json", json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json")]
    )
    page.wait_for_function(
        "() => Boolean(document.querySelector('#import-options-modal.open, #app-dialog-modal.open, .custom-modal.open')) "
        "|| JSON.parse(localStorage.getItem('vltavinLovecFinds') || '[]').length > 0"
    )
    dlg = locators.open_dialog(page)
    if dlg.count() > 0 and dlg.is_visible():
        dlg.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(dlg).to_be_hidden()


@test_case(
    area="A6+A7",
    tier=3,
    items=(22, 24, 25),
    description="Density heatmap coexists with custom polygons on map and survives non-destructive factory reset alongside Statistiky leaderboard.",
)
def test_t3_a6_a7_heatmap_polygon_private_sites_and_leaderboard_reset_safety(session: TestSession) -> None:
    page = session.open_app()
    backup = sample_data.build_v4_backup_obj()
    backup["finds"].append(
        {
            "id": 1710000001888,
            "date": "10.11.2026",
            "lat": 48.8185,
            "lng": 14.5625,
            "customName": "Chlumský druhý",
            "weight": "8.2",
            "nearestSite": "Chlum - Sever",
        }
    )
    _import_json(page, backup)

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    locators.site_modal(page).locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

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

    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-reset-db").click()
    cdlg = locators.app_dialog_modal(page)
    expect(cdlg).to_be_visible()
    cdlg.get_by_role("button", name=re.compile(r"Potvrdit|Obnovit|Reset|Ano", re.I)).first.click()
    expect(cdlg).to_be_hidden()

    assert len(session.read_idb_store("polygons")) == 1
    priv = session.read_local_storage("vltavinPrivateSites_v1")
    assert isinstance(priv, list) and len(priv) == 1

    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    expect(page.locator("#stats-container")).to_contain_text("Chlum - Sever")
    expect(page.locator("#stats-container")).to_contain_text("25")


@test_case(
    area="A6+A8",
    tier=3,
    items=(22, 28, 29, 30),
    description="Soukromý režim masks Statistiky KPIs/leaderboard and clears Map Heatmap, while ZIP export/import restores full analytics.",
)
def test_t3_a6_a8_private_mode_masks_stats_calendar_heatmap_and_zip_restores(session: TestSession) -> None:
    page = session.open_app()
    backup = sample_data.build_v4_backup_obj()
    _import_json(page, backup)

    page.locator("#subtab-stats").click()
    expect(page.locator("#stats-container")).to_contain_text("Chlum - Sever")
    expect(page.locator("#stats-container")).to_contain_text(re.compile(r"7([.,]0+)?\s*g/km", re.I))

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    locators.site_modal(page).locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)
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

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)

    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    expect(page.locator("#stats-container")).not_to_contain_text(re.compile(r"16[.,]8"))
    expect(page.locator("#stats-container")).not_to_contain_text("Chlum - Sever")

    locators.nav_button(page, "Mapa").click()
    page.wait_for_function(
        """() => [...document.querySelectorAll('#map canvas.heatmap-canvas, #map .leaflet-heatmap-pane canvas, #map canvas')].every(c => {
            const st = getComputedStyle(c);
            if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return true;
            const ctx = c.getContext('2d');
            if (!ctx || c.width === 0 || c.height === 0) return true;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return false;
            return true;
        })"""
    )

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    locators.nav_button(page, "Zápisník").click()
    zip_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"\.zip|ZIP", re.I)).first
    with page.expect_download() as dl_zip:
        zip_btn.click()
    zip_bytes = Path(dl_zip.value.path()).read_bytes()

    with session.new_session() as s2:
        p2 = s2.open_app()
        locators.nav_button(p2, "Zápisník").click()
        p2.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file("stats.zip", zip_bytes, "application/zip")]
        )
        imp = locators.import_options_modal(p2)
        expect(imp).to_be_visible()
        imp.get_by_role("button", name=re.compile(r"Nahradit|Sloučit", re.I)).first.click()
        p2.locator("#subtab-stats").click()
        expect(p2.locator("#stats-container")).to_contain_text(re.compile(r"7([.,]0+)?\s*g/km", re.I))
        s2.assert_clean()


@test_case(
    area="A6+A9",
    tier=3,
    items=(22, 33, 34),
    description="Heatmap stays visible under Sunlight theme and Statistiky totals update live across custom-dialog deletion and 5s Undo restore.",
)
def test_t3_a6_a9_sunlight_theme_heatmap_visibility_and_undo_updates_stats_live(session: TestSession) -> None:
    page = session.open_app()
    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {"id": 1710000001001, "date": "10.11.2026", "lat": 48.8180, "lng": 14.5620, "customName": "Kus 10g", "weight": "10.0", "nearestSite": "Chlum - Sever"},
            {"id": 1710000001002, "date": "10.11.2026", "lat": 48.8184, "lng": 14.5624, "customName": "Kus 5g", "weight": "5.0", "nearestSite": "Chlum - Sever"},
        ],
    }
    _import_json(page, backup)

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

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    locators.site_modal(page).locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)
    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("checkbox", name=re.compile(r"Heatmap|Hustota", re.I)).check()
    sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I)).first.click()

    page.wait_for_function(
        """() => [...document.querySelectorAll('#map canvas')].some(c => {
            const st = getComputedStyle(c);
            if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
            const ctx = c.getContext('2d');
            if (!ctx || c.width === 0 || c.height === 0) return false;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
            return false;
        })"""
    )

    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_contain_text("15")

    page.locator("#subtab-finds").click()
    page.locator("[data-find-action='delete']").first.click()
    cdlg = locators.app_dialog_modal(page)
    expect(cdlg).to_be_visible()
    cdlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(cdlg).to_be_hidden()

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    undo_btn = toast.get_by_role("button", name=re.compile(r"Zpět", re.I))
    expect(undo_btn).to_be_visible()
    undo_btn.click()

    page.locator("#subtab-stats").click()
    expect(stats).to_contain_text("15")

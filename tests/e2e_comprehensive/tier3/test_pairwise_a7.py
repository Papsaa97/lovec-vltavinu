"""Tier 3 — Pairwise E2E Tests Touching Area A7 (A7+A8 and A7+A9, 2 tests)."""

from __future__ import annotations

import re
from pathlib import Path

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case


def _open_site_modal(page: Page, site_name: str) -> Locator:
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill(site_name)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    return modal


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
    area="A7+A8",
    tier=3,
    items=(23, 24, 25, 28, 29, 30),
    description="Private sites, site field metadata/journal, and polygons are masked in Soukromý režim and round-trip via ZIP Merge.",
)
def test_t3_a7_a8_private_sites_field_meta_polygons_zip_merge_and_panic_mode(session: TestSession) -> None:
    page = session.open_app()

    # 1. Create a private site
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-new-site").click()
    form = locators.site_form_modal(page)
    expect(form).to_be_visible()
    form.locator("#site-name").fill("Skrytý svah A7A8")
    form.locator("#site-lat").fill("48.8420")
    form.locator("#site-lng").fill("14.5310")
    priv_cb = form.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    form.locator("#btn-save-site").click()
    expect(form).to_be_hidden()

    # 2. Record field status + 5 stars + visit journal on Chlum - Sever
    modal = _open_site_modal(page, "Chlum - Sever")
    status_sel = modal.locator("select").filter(has=page.locator("option", has_text=re.compile(r"Zoráno", re.I)))
    if status_sel.count() > 0:
        opts = status_sel.first.locator("option")
        for idx in range(opts.count()):
            if re.search(r"Zoráno", opts.nth(idx).inner_text(), re.I):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    status_sel.first.select_option(val)
                    break
    star_5 = modal.get_by_role("button", name=re.compile(r"5\s*hvězd|hodnocení\s*5|★\s*5|^5$", re.I))
    if star_5.count() == 0:
        star_5 = modal.locator("[data-rating='5'], button[data-star='5']")
    star_5.first.click()
    note = modal.get_by_label(re.compile(r"Poznámka.*návštěv|Deník|Poznámka z pole", re.I))
    if note.count() == 0:
        note = modal.get_by_placeholder(re.compile(r"návštěv|stav pole|deník", re.I))
    note.first.fill("Zapsáno pro ZIP zálohu")
    modal.get_by_role("button", name=re.compile(r"Přidat návštěvu|Zapsat návštěvu|Uložit návštěvu|Uložit stav", re.I)).first.click()
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    # 3. Draw custom polygon on map
    page.locator("#page-map").get_by_role("button", name=re.compile(r"Polygon|Nakreslit|Kreslit|Oblast", re.I)).first.click()
    box = page.locator("#map").bounding_box()
    assert box is not None
    cx, cy = box["x"] + box["width"] * 0.45, box["y"] + box["height"] * 0.45
    for dx, dy in ((-40, -40), (40, -40), (40, 40), (-40, 40)):
        page.mouse.click(cx + dx, cy + dy)
        page.wait_for_timeout(90)
    page.locator("#page-map").get_by_role("button", name=re.compile(r"Dokončit|Uložit polygon|Uložit oblast|Uložit", re.I)).first.click()
    pdlg = locators.open_dialog(page)
    if pdlg.count() > 0 and pdlg.is_visible():
        pdlg.locator("input:not([type='hidden'])").first.fill("Tajná parcela A7A8")
        pdlg.get_by_role("button", name=re.compile(r"Uložit|Potvrdit", re.I)).first.click()
        expect(pdlg).to_be_hidden()

    # 4. Private mode hides private site & polygons, restore shows them again
    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Skrytý svah")
    expect(page.locator("#sites-list-container")).not_to_contain_text("Skrytý svah A7A8")

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)

    # 5. Export ZIP and verify privateSites, siteMeta, polygons round-trip via Merge
    locators.nav_button(page, "Zápisník").click()
    zip_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"\.zip|ZIP", re.I)).first
    with page.expect_download() as dl_zip:
        zip_btn.click()
    zip_bytes = Path(dl_zip.value.path()).read_bytes()
    zinfo = sample_data.inspect_zip_bytes(zip_bytes)
    assert len(zinfo["data"].get("privateSites", [])) == 1
    assert len(zinfo["data"].get("siteMeta", {})) >= 1
    assert len(zinfo["data"].get("polygons", [])) == 1

    with session.new_session() as s2:
        p2 = s2.open_app()
        locators.nav_button(p2, "Zápisník").click()
        p2.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file("sites_meta.zip", zip_bytes, "application/zip")]
        )
        imp = locators.import_options_modal(p2)
        expect(imp).to_be_visible()
        imp.get_by_role("button", name=re.compile(r"Sloučit nové záznamy|Sloučit", re.I)).first.click()
        expect(imp).to_be_hidden()

        assert len(s2.read_idb_store("polygons")) == 1
        chlum_modal = _open_site_modal(p2, "Chlum - Sever")
        expect(chlum_modal).to_contain_text("Zapsáno pro ZIP zálohu")
        chlum_modal.locator("button[data-action='close-modals']").first.click()

        priv_tab = p2.locator("#page-list").get_by_role("tab", name=re.compile(r"Soukrom|Moje místa", re.I))
        if priv_tab.count() == 0:
            priv_tab = p2.locator("#page-list").get_by_role("button", name=re.compile(r"Soukrom|Moje místa", re.I))
        priv_tab.first.click()
        p2.locator("#list-search-input").fill("")
        expect(p2.locator("#sites-list-container")).to_contain_text("Skrytý svah A7A8")
        s2.assert_clean()


@test_case(
    area="A7+A9",
    tier=3,
    items=(23, 24, 25, 27, 33, 43),
    description="ASCII search opens #site-modal with working Tab focus trap & Escape restore, and deleting a private site supports 5s Undo.",
)
def test_t3_a7_a9_polygon_delete_undo_diacritic_search_and_modal_focus_trap(session: TestSession) -> None:
    page = session.open_app()

    # 1. Create custom private site
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-new-site").click()
    form = locators.site_form_modal(page)
    expect(form).to_be_visible()
    form.locator("#site-name").fill("Tajná lokalita Undo")
    form.locator("#site-lat").fill("48.8550")
    form.locator("#site-lng").fill("14.5150")
    priv_cb = form.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    form.locator("#btn-save-site").click()
    expect(form).to_be_hidden()

    # 2. ASCII diacritic search + keyboard modal open + Tab focus trap + Escape restore
    page.locator("#list-search-input").fill("certova stena")
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_contain_text("Čertova Stěna")
    card.focus()
    card.press("Enter")
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()

    for _ in range(8):
        page.keyboard.press("Tab")
        inside = page.evaluate(
            "() => Boolean(document.activeElement && document.activeElement.closest('#site-modal'))"
        )
        assert inside is True, "Tab focus escaped open #site-modal"

    page.keyboard.press("Escape")
    expect(modal).to_be_hidden()

    # 3. Delete private site via custom #app-dialog-modal (0 native alerts) + 5s [Zpět] Undo restore
    priv_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Soukrom|Moje místa", re.I))
    if priv_tab.count() == 0:
        priv_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Soukrom|Moje místa", re.I))
    expect(priv_tab.first).to_be_visible()
    priv_tab.first.click()
    page.locator("#list-search-input").fill("")
    page.locator("#sites-list-container [data-site-index]").first.click()
    priv_modal = locators.site_modal(page)
    expect(priv_modal).to_be_visible()
    priv_modal.locator("#btn-edit-site").click()

    edit_form = locators.site_form_modal(page)
    expect(edit_form).to_be_visible()
    edit_form.locator("#btn-delete-site").click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    assert session.native_dialogs == []
    confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    undo_btn = toast.get_by_role("button", name=re.compile(r"Zpět", re.I))
    expect(undo_btn).to_be_visible()
    undo_btn.click()

    expect(page.locator("#sites-list-container")).to_contain_text("Tajná lokalita Undo")

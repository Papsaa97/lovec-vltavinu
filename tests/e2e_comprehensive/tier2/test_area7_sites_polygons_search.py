"""Tier 2 — Area A7: Enriched Sites, Field Journal, Polygons, Private Migration & Search Edge Cases (5 tests)."""

from __future__ import annotations

import json
import re

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A7"


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


def _open_site_modal(page: Page, site_name: str) -> Locator:
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill(site_name)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    return modal


@test_case(
    area=AREA,
    tier=2,
    items=(24,),
    description="Polygons with fewer than 3 vertices are rejected cleanly; adding a 3rd vertex allows saving valid triangle.",
)
def test_t2_a7_polygon_less_than_3_vertices_validation(session: TestSession) -> None:
    page = _open_app_clean(session)
    modal = _open_site_modal(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(200)

    draw_btn = page.locator("#page-map").get_by_role(
        "button", name=re.compile(r"Polygon|Nakreslit|Kreslit|Oblast", re.I)
    ).first
    expect(draw_btn).to_be_visible()
    draw_btn.click()

    box = page.locator("#map").bounding_box()
    assert box is not None
    cx = box["x"] + box["width"] * 0.45
    cy = box["y"] + box["height"] * 0.45

    # Click only 2 vertices (< 3)
    page.mouse.click(cx - 40, cy - 30)
    page.wait_for_timeout(120)
    page.mouse.click(cx + 40, cy - 30)
    page.wait_for_timeout(120)

    finish_btn = page.locator("#page-map").get_by_role(
        "button", name=re.compile(r"Dokončit|Uložit polygon|Uložit oblast|Uložit", re.I)
    ).first
    expect(finish_btn).to_be_visible()

    if finish_btn.is_enabled():
        finish_btn.click()
        page.wait_for_timeout(150)
        err_dlg = locators.app_dialog_modal(page)
        if err_dlg.count() > 0 and err_dlg.is_visible():
            err_dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
            expect(err_dlg).to_be_hidden()

    assert session.read_idb_store("polygons") == [], "Polygon with < 3 vertices must not be saved"
    assert session.native_dialogs == []

    # Add a 3rd vertex -> valid triangle can now be saved
    page.mouse.click(cx, cy + 45)
    page.wait_for_timeout(120)
    expect(finish_btn).to_be_enabled()
    finish_btn.click()

    save_dlg = locators.open_dialog(page)
    if save_dlg.count() > 0 and save_dlg.is_visible():
        name_inp = save_dlg.get_by_label(re.compile(r"Název", re.I))
        if name_inp.count() == 0:
            name_inp = save_dlg.locator("input[type='text']").first
        else:
            name_inp = name_inp.first
        name_inp.fill("Trojúhelník Chlum")
        save_dlg.get_by_role("button", name=re.compile(r"Uložit|Potvrdit", re.I)).first.click()
        expect(save_dlg).to_be_hidden()

    polys = session.read_idb_store("polygons")
    assert len(polys) == 1
    assert polys[0].get("name") == "Trojúhelník Chlum"
    assert len(polys[0].get("points", [])) >= 3
    assert polys[0].get("areaM2", 0) > 0


@test_case(
    area=AREA,
    tier=2,
    items=(27,),
    description="Multi-diacritic Czech queries (ř, š, č, ž, ů, ě, á) match identically with or without diacritics across views.",
)
def test_t2_a7_multi_diacritic_czech_sites_search(session: TestSession) -> None:
    page = _open_app_clean(session)

    # Log a multi-diacritic find first
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Štěpánovický žlutý ježek")
    dlg.locator("#find-weight").fill("10.5")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    # 1. Remaining multi-diacritic database cases (items 5..8) + uppercase/accented queries
    locators.nav_button(page, "Databáze").click()
    db_search = page.locator("#list-search-input")
    for item in sample_data.DIACRITIC_SEARCH_CASES[5:]:
        db_search.fill(item["query"])
        cnt = page.locator("#sites-list-container [data-site-index]").count()
        assert item["min_hits"] <= cnt <= item["max_hits"], (
            f"Query {item['query']!r} expected {item['min_hits']}..{item['max_hits']}, got {cnt}"
        )
        expect(page.locator("#sites-list-container")).to_contain_text(item["expected"])

    for accented_q, expected_site in (("ČERTOVA STĚNA", "Čertova Stěna"), ("ŽUMBERK", "Žumberk"), ("ŘEZNOVICE", "Řeznovice")):
        db_search.fill(accented_q)
        expect(page.locator("#sites-list-container")).to_contain_text(expected_site)

    # 2. Zápisník ASCII + accented mixed search
    locators.nav_button(page, "Zápisník").click()
    page.locator("#find-search-input").fill("stepanovicky zluty jezek")
    expect(page.locator("#logbook-list")).to_contain_text("Štěpánovický žlutý ježek")

    # 3. Mapa ASCII search for Řeznovice / Věžovatá Pláně
    locators.nav_button(page, "Mapa").click()
    page.locator("#map-search").fill("vezovata")
    page.wait_for_function("() => (document.querySelector('#radar-text')?.innerText || '').includes('Věžovatá')")


@test_case(
    area=AREA,
    tier=2,
    items=(23, 25),
    description="Private site tracks multi-visit field status history across reload and deletes cleanly without harming 199 public sites.",
)
def test_t2_a7_delete_private_site_and_edit_field_status_history(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Databáze").click()

    page.locator("#btn-new-site").click()
    form = locators.site_form_modal(page)
    expect(form).to_be_visible()
    form.locator("#site-name").fill("Soukromé pole k smazání")
    form.locator("#site-short").fill("Tajná mez")
    form.locator("#site-lat").fill("48.8600")
    form.locator("#site-lng").fill("14.5100")
    priv_cb = form.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    form.locator("#btn-save-site").click()
    expect(form).to_be_hidden()

    priv_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Soukrom|Moje místa", re.I))
    if priv_tab.count() == 0:
        priv_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Soukrom|Moje místa", re.I))
    expect(priv_tab.first).to_be_visible()
    priv_tab.first.click()

    page.locator("#sites-list-container [data-site-index]").first.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()

    # Log Visit 1 (Kukuřice, 2 stars) then Visit 2 (Zoráno, 5 stars)
    for status_re, star_num, note_text in (
        (r"Kukuřice", 2, "První kontrola – vysoký porost"),
        (r"Zoráno", 5, "Druhá kontrola – čerstvě zoráno"),
    ):
        status_sel = modal.locator("select").filter(has=page.locator("option", has_text=re.compile(status_re, re.I)))
        if status_sel.count() > 0:
            opts = status_sel.first.locator("option")
            chosen = None
            for idx in range(opts.count()):
                if re.search(status_re, opts.nth(idx).inner_text(), re.I):
                    chosen = opts.nth(idx).get_attribute("value")
                    break
            assert chosen is not None
            status_sel.first.select_option(chosen)
        else:
            modal.get_by_role("button", name=re.compile(status_re, re.I)).first.click()

        star_btn = modal.get_by_role("button", name=re.compile(rf"{star_num}\s*hvězd|hodnocení\s*{star_num}|★\s*{star_num}|^{star_num}$", re.I))
        if star_btn.count() == 0:
            star_btn = modal.locator(f"[data-rating='{star_num}'], button[data-star='{star_num}']")
        star_btn.first.click()

        visit_note = modal.get_by_label(re.compile(r"Poznámka.*návštěv|Deník|Poznámka z pole", re.I))
        if visit_note.count() == 0:
            visit_note = modal.get_by_placeholder(re.compile(r"návštěv|stav pole|deník", re.I))
        visit_note.first.fill(note_text)
        modal.get_by_role("button", name=re.compile(r"Přidat návštěvu|Zapsat návštěvu|Uložit návštěvu|Uložit stav", re.I)).first.click()

    expect(modal).to_contain_text("První kontrola – vysoký porost")
    expect(modal).to_contain_text("Druhá kontrola – čerstvě zoráno")

    # Reload and verify full visit history persisted
    page.reload(wait_until="networkidle")
    session.dismiss_startup_if_open()
    locators.nav_button(page, "Databáze").click()
    priv_tab.first.click()
    page.locator("#sites-list-container [data-site-index]").first.click()
    modal = locators.site_modal(page)
    expect(modal).to_contain_text("Zoráno")
    expect(modal).to_contain_text("První kontrola – vysoký porost")
    expect(modal).to_contain_text("Druhá kontrola – čerstvě zoráno")

    # Delete private site via edit modal + custom confirm
    modal.locator("#btn-edit-site").click()
    edit_form = locators.site_form_modal(page)
    expect(edit_form).to_be_visible()
    edit_form.locator("#btn-delete-site").click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()

    expect(page.locator("#sites-list-container")).not_to_contain_text("Soukromé pole k smazání")
    # Wait past any 5s undo buffer if present before asserting permanent removal
    toast = locators.toast_shown(page)
    if toast.count() > 0 and toast.get_by_role("button", name=re.compile(r"Zpět", re.I)).count() > 0:
        page.wait_for_timeout(5200)

    priv_sites = session.read_local_storage("vltavinPrivateSites_v1")
    assert not priv_sites or not any(s.get("name") == "Soukromé pole k smazání" for s in priv_sites)

    pub_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Veřejn|Výchozí|199", re.I))
    if pub_tab.count() == 0:
        pub_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Veřejn|Výchozí|199", re.I))
    pub_tab.first.click()
    expect(page.locator("#db-total-count")).to_have_text("199")


@test_case(
    area=AREA,
    tier=2,
    items=(25, 26),
    description="Importing a legacy v3 backup with custom sites migrates them into Private Sites while keeping all 199 public sites.",
)
def test_t2_a7_legacy_v3_custom_site_migration_into_private(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Zápisník").click()

    v3_bytes = json.dumps(sample_data.build_v3_backup_obj(), ensure_ascii=False).encode("utf-8")
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("v3_custom_site.json", v3_bytes, "application/json")]
    )
    imp_dlg = locators.open_dialog(page)
    if imp_dlg.count() > 0 and imp_dlg.is_visible():
        imp_dlg.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(imp_dlg).to_be_hidden()

    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#db-total-count")).to_have_text("199")
    page.locator("#list-search-input").fill("Chlum - Sever")
    expect(page.locator("#sites-list-container")).to_contain_text("Chlum - Sever")

    priv_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Soukrom|Moje místa", re.I))
    if priv_tab.count() == 0:
        priv_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Soukrom|Moje místa", re.I))
    expect(priv_tab.first).to_be_visible()
    priv_tab.first.click()
    page.locator("#list-search-input").fill("")
    expect(page.locator("#sites-list-container")).to_contain_text("Testovací lokalita v3")

    priv_sites = session.read_local_storage("vltavinPrivateSites_v1")
    assert isinstance(priv_sites, list) and any(s.get("name") == "Testovací lokalita v3" for s in priv_sites)


@test_case(
    area=AREA,
    tier=2,
    items=(26, 27),
    description="Database A-Z sort uses true Czech collation (C < Č < H < Ch < I < Z < Ž) and Nearest sort uses live GPS.",
)
def test_t2_a7_site_sort_nearest_vs_az_czech_collation(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Databáze").click()

    page.locator("[data-sort='az']").click()
    names = page.evaluate(
        "() => [...document.querySelectorAll('#sites-list-container [data-site-index] .font-bold')].map(el => el.textContent.trim())"
    )
    assert len(names) == 199

    expected_order = [
        "Citonice",
        "Čertova Stěna",
        "Hluboká n/Vlt",
        "Chlum - Sever",
        "Ivančice",
        "Zliv",
        "Žumberk",
    ]
    indices = [names.index(n) for n in expected_order]
    assert indices == sorted(indices), f"A-Z sort violated Czech collation order {expected_order}: {indices}"

    # Verify Item 26 (enriched non-generic site descriptions) + Item 27 (diacritic-insensitive search)
    descs_seen: list[str] = []
    for query_txt, expected_name in (("zumberk", "Žumberk"), ("citonice", "Citonice"), ("certova stena", "Čertova Stěna")):
        page.locator("#list-search-input").fill(query_txt)
        cards = page.locator("#sites-list-container [data-site-index]")
        expect(cards.first).to_be_visible()
        expect(page.locator("#sites-list-container")).to_contain_text(expected_name)
        cards.first.click()
        smodal = locators.site_modal(page)
        expect(smodal).to_be_visible()
        expect(smodal.locator("#inherited-info-notice")).to_be_hidden()
        desc_txt = smodal.locator("#modal-desc").inner_text().strip()
        assert len(desc_txt) >= 30, f"Expected enriched non-generic description for {expected_name}, got {desc_txt!r}"
        if expected_name == "Čertova Stěna":
            assert "NPR Zákaz!" in smodal.locator("#modal-risks").inner_text()
        descs_seen.append(desc_txt)
        smodal.locator("button[data-action='close-modals']").first.click()
        expect(smodal).to_be_hidden()
    assert len(set(descs_seen)) == 3, f"Expected distinct enriched descriptions across sites: {descs_seen}"
    page.locator("#list-search-input").fill("")

    # Emit GPS right on Slavice (Morava: 49.2020, 15.8950) and verify Nejbližší switches to GPS ref
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.locator("#btn-locate").click()
    session.emit_gps(49.2020, 15.8950, 5.0)
    page.wait_for_function("() => (document.querySelector('#radar-text')?.innerText || '').includes('Slavice')")

    locators.nav_button(page, "Databáze").click()
    page.locator("[data-sort='nearest']").click()
    expect(page.locator("#sort-ref-label")).to_contain_text(re.compile(r"GPS", re.I))

    top_name = page.locator("#sites-list-container [data-site-index] .font-bold").first.inner_text().strip()
    assert top_name == "Slavice", f"Expected Slavice first on GPS Nearest sort, got {top_name!r}"
    dists = page.evaluate(
        "() => [...document.querySelectorAll('#sites-list-container [data-site-dist]')].map(el => Number(el.dataset.siteDist))"
    )
    assert len(dists) == 199 and dists == sorted(dists)
    assert dists[0] < 500

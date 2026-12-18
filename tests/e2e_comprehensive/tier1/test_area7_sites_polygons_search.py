"""Tier 1 — Area A7: Enriched 199 Sites, Field Status/Journal/Rating, Polygons, Private Reset & Diacritic Search (6 tests)."""

from __future__ import annotations

import json
import re

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A7"


def _open_site_modal(page: Page, site_name: str) -> Locator:
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill(site_name)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    return modal


def _draw_square_polygon_on_map(page: Page, name: str) -> None:
    draw_btn = page.locator("#page-map").get_by_role(
        "button", name=re.compile(r"Polygon|Nakreslit|Kreslit|Oblast", re.I)
    ).first
    expect(draw_btn).to_be_visible()
    draw_btn.click()

    box = page.locator("#map").bounding_box()
    assert box is not None
    cx = box["x"] + box["width"] * 0.45
    cy = box["y"] + box["height"] * 0.45
    for dx, dy in ((-45, -45), (45, -45), (45, 45), (-45, 45)):
        page.mouse.click(cx + dx, cy + dy)
        page.wait_for_timeout(120)

    finish_btn = page.locator("#page-map").get_by_role(
        "button", name=re.compile(r"Dokončit|Uložit polygon|Uložit oblast|Uložit", re.I)
    ).first
    expect(finish_btn).to_be_visible()
    finish_btn.click()

    dlg = locators.open_dialog(page)
    if dlg.count() > 0 and dlg.is_visible():
        name_input = dlg.get_by_label(re.compile(r"Název", re.I))
        if name_input.count() == 0:
            name_input = dlg.locator("input[type='text']").first
        else:
            name_input = name_input.first
        name_input.fill(name)

        cat_sel = dlg.locator("select")
        if cat_sel.count() > 0:
            opts = cat_sel.first.locator("option")
            for idx in range(opts.count()):
                if re.search(r"Oblíbené pole", opts.nth(idx).inner_text(), re.I):
                    val = opts.nth(idx).get_attribute("value")
                    if val is not None:
                        cat_sel.first.select_option(val)
                        break

        dlg.get_by_role("button", name=re.compile(r"Uložit|Potvrdit", re.I)).first.click()
        expect(dlg).to_be_hidden()


@test_case(
    area=AREA,
    tier=1,
    items=(26,),
    description="All 199 DEFAULT_SITES preserve Chlum <30m, Čertova Stěna 'NPR Zákaz!', and enriched individual descriptions.",
)
def test_t1_a7_199_enriched_sites_and_contract_invariants(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#db-total-count")).to_have_text("199")

    for site_name in ("Chlum - Sever", "Koroseky", "Dukovany", "Ledenice", "Týn n/Vlt", "Žumberk"):
        modal = _open_site_modal(page, site_name)
        expect(modal.locator("#inherited-info-notice")).to_be_hidden()
        desc_text = modal.locator("#modal-desc").inner_text().strip()
        assert len(desc_text) >= 20, f"Expected enriched site description for {site_name}, got {desc_text!r}"
        modal.locator("button[data-action='close-modals']").first.click()
        expect(modal).to_be_hidden()

    cert_modal = _open_site_modal(page, "Čertova Stěna")
    assert "NPR Zákaz!" in cert_modal.locator("#modal-risks").inner_text()
    cert_modal.locator("button[data-action='close-modals']").first.click()

    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.locator("#btn-locate").click()
    session.emit_gps(48.8181, 14.5621, 5.0)

    page.wait_for_function("() => (document.querySelector('#radar-text')?.innerText || '').includes('Chlum')")
    radar_txt = page.locator("#radar-text").inner_text()
    m = re.search(r"(\d+)\s*m\b", radar_txt)
    assert m is not None and int(m.group(1)) < 30, f"Expected Chlum < 30 m on radar, got {radar_txt!r}"


@test_case(
    area=AREA,
    tier=1,
    items=(23,),
    description="Site Detail saves field status ('Zoráno'), 1-5 star rating, and visit journal entry persisted across reload.",
)
def test_t1_a7_site_field_status_star_rating_and_visit_journal(session: TestSession) -> None:
    page = session.open_app()
    modal = _open_site_modal(page, "Chlum - Sever")

    status_sel = modal.locator("select").filter(has=page.locator("option", has_text=re.compile(r"Zoráno", re.I)))
    if status_sel.count() > 0:
        opts = status_sel.first.locator("option")
        chosen_status = None
        for idx in range(opts.count()):
            if re.search(r"Zoráno", opts.nth(idx).inner_text(), re.I):
                chosen_status = opts.nth(idx).get_attribute("value")
                break
        assert chosen_status is not None
        status_sel.first.select_option(chosen_status)
    else:
        modal.get_by_role("button", name=re.compile(r"Zoráno", re.I)).first.click()

    star_5 = modal.get_by_role("button", name=re.compile(r"5\s*hvězd|hodnocení\s*5|★\s*5|^5$", re.I))
    if star_5.count() == 0:
        star_5 = modal.locator("[data-rating='5'], button[data-star='5']")
    expect(star_5.first).to_be_visible()
    star_5.first.click()

    visit_note = modal.get_by_label(re.compile(r"Poznámka.*návštěv|Deník|Poznámka z pole", re.I))
    if visit_note.count() == 0:
        visit_note = modal.get_by_placeholder(re.compile(r"návštěv|stav pole|deník", re.I))
    expect(visit_note.first).to_be_visible()
    visit_note.first.fill("Zoráno po dešti, dobrá viditelnost")

    save_visit_btn = modal.get_by_role("button", name=re.compile(r"Přidat návštěvu|Zapsat návštěvu|Uložit návštěvu|Uložit stav", re.I))
    expect(save_visit_btn.first).to_be_visible()
    save_visit_btn.first.click()

    expect(modal).to_contain_text("Zoráno po dešti, dobrá viditelnost")
    meta_store = session.read_local_storage("vltavinSiteMeta_v1")
    assert isinstance(meta_store, dict) and len(meta_store) >= 1, f"Expected vltavinSiteMeta_v1 saved: {meta_store}"

    page.reload(wait_until="networkidle")
    session.dismiss_startup_if_open()
    reloaded_modal = _open_site_modal(page, "Chlum - Sever")
    expect(reloaded_modal).to_contain_text("Zoráno")
    expect(reloaded_modal).to_contain_text("Zoráno po dešti, dobrá viditelnost")


@test_case(
    area=AREA,
    tier=1,
    items=(24,),
    description="Users draw custom field polygons on Leaflet map with calculated area and IndexedDB persistence.",
)
def test_t1_a7_draw_custom_field_polygon_area_and_idb_persistence(session: TestSession) -> None:
    page = session.open_app()
    modal = _open_site_modal(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    _draw_square_polygon_on_map(page, "Horní pole Chlum")

    polys = session.read_idb_store("polygons")
    assert len(polys) == 1, f"Expected 1 saved polygon in IDB, got {polys}"
    assert polys[0].get("name") == "Horní pole Chlum"
    assert len(polys[0].get("points", [])) >= 4
    assert polys[0].get("areaM2", 0) > 0

    expect(page.locator("#map svg path.leaflet-interactive").first).to_be_visible()

    page.reload(wait_until="networkidle")
    session.dismiss_startup_if_open()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    assert len(session.read_idb_store("polygons")) == 1


@test_case(
    area=AREA,
    tier=1,
    items=(25,),
    description="Private sites live in a separate layer/tab and survive non-destructive factory database reset.",
)
def test_t1_a7_private_site_tab_and_non_destructive_factory_reset(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Databáze").click()

    page.locator("#btn-new-site").click()
    form = locators.site_form_modal(page)
    expect(form).to_be_visible()
    form.locator("#site-name").fill("Tajná pískovna X")
    form.locator("#site-short").fill("Soukromé ložisko")
    form.locator("#site-lat").fill("48.8500")
    form.locator("#site-lng").fill("14.5200")
    priv_cb = form.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    form.locator("#btn-save-site").click()
    expect(form).to_be_hidden()

    # Also customize a public factory site
    pub_modal = _open_site_modal(page, "Chlum - Sever")
    pub_modal.locator("#btn-edit-site").click()
    edit_form = locators.site_form_modal(page)
    expect(edit_form).to_be_visible()
    edit_form.locator("#site-short").fill("Dočasná úprava Chlum")
    edit_form.locator("#btn-save-site").click()
    expect(edit_form).to_be_hidden()

    # Check Private vs Public tab/filter separation
    priv_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Soukrom|Moje místa", re.I))
    if priv_tab.count() == 0:
        priv_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Soukrom|Moje místa", re.I))
    expect(priv_tab.first).to_be_visible()
    priv_tab.first.click()
    page.locator("#list-search-input").fill("")
    expect(page.locator("#sites-list-container")).to_contain_text("Tajná pískovna X")
    expect(page.locator("#sites-list-container")).not_to_contain_text("Chlum - Sever")

    pub_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Veřejn|Výchozí|199", re.I))
    if pub_tab.count() == 0:
        pub_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Veřejn|Výchozí|199", re.I))
    expect(pub_tab.first).to_be_visible()
    pub_tab.first.click()
    expect(page.locator("#db-total-count")).to_have_text("199")

    # Non-destructive factory reset via custom #app-dialog-modal
    page.locator("#btn-reset-db").click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    confirm_dlg.get_by_role("button", name=re.compile(r"Potvrdit|Obnovit|Reset|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()
    assert session.native_dialogs == []

    expect(page.locator("#db-total-count")).to_have_text("199")
    page.locator("#list-search-input").fill("Chlum - Sever")
    expect(page.locator("#sites-list-container")).not_to_contain_text("Dočasná úprava Chlum")

    priv_tab.first.click()
    page.locator("#list-search-input").fill("")
    expect(page.locator("#sites-list-container")).to_contain_text("Tajná pískovna X")
    priv_sites = session.read_local_storage("vltavinPrivateSites_v1")
    assert isinstance(priv_sites, list) and any(s.get("name") == "Tajná pískovna X" for s in priv_sites)


@test_case(
    area=AREA,
    tier=1,
    items=(27,),
    description="Diacritic-insensitive search matches Czech localities and finds across Databáze, Zápisník, and Mapa.",
)
def test_t1_a7_diacritic_insensitive_search_across_all_3_views(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Žlutý ježek Řeznovice")
    dlg.locator("#find-weight").fill("9.4")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    # 1. Databáze
    locators.nav_button(page, "Databáze").click()
    db_search = page.locator("#list-search-input")
    for item in sample_data.DIACRITIC_SEARCH_CASES[:5]:
        db_search.fill(item["query"])
        cards = page.locator("#sites-list-container [data-site-index]")
        cnt = cards.count()
        assert item["min_hits"] <= cnt <= item["max_hits"], (
            f"Query {item['query']!r} expected {item['min_hits']}..{item['max_hits']} hits, got {cnt}"
        )
        expect(page.locator("#sites-list-container")).to_contain_text(item["expected"])

    # 2. Zápisník
    locators.nav_button(page, "Zápisník").click()
    page.locator("#find-search-input").fill("zluty jezek reznovice")
    expect(page.locator("#logbook-list")).to_contain_text("Žlutý ježek Řeznovice")

    # 3. Mapa
    locators.nav_button(page, "Mapa").click()
    page.locator("#map-search").fill("zumberk")
    page.wait_for_function("() => (document.querySelector('#radar-text')?.innerText || '').includes('Žumberk')")


@test_case(
    area=AREA,
    tier=1,
    items=(24,),
    description="Users can drag vertices of an existing field polygon (updating area) and delete the polygon cleanly.",
)
def test_t1_a7_edit_and_delete_polygon_vertices(session: TestSession) -> None:
    page = session.open_app()
    modal = _open_site_modal(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    _draw_square_polygon_on_map(page, "Zkušební polygon")
    polys_before = session.read_idb_store("polygons")
    assert len(polys_before) == 1
    area_before = float(polys_before[0]["areaM2"])

    edit_poly_btn = page.locator("#page-map").get_by_role(
        "button", name=re.compile(r"Upravit polygon|Editovat|Polygony", re.I)
    )
    if edit_poly_btn.count() > 0 and edit_poly_btn.first.is_visible():
        edit_poly_btn.first.click()
        page.wait_for_timeout(150)
        dlg = locators.open_dialog(page)
        if dlg.count() > 0 and dlg.is_visible():
            row_edit = dlg.get_by_role("button", name=re.compile(r"Upravit|Editovat", re.I))
            if row_edit.count() > 0:
                row_edit.first.click()

    if page.locator("#map .polygon-vertex, #map .leaflet-marker-draggable, #map .leaflet-editing-icon").count() == 0:
        poly_pt = page.evaluate(
            """() => {
                const paths = [...document.querySelectorAll('#map .leaflet-polygon-pane path.leaflet-interactive, #map svg path.leaflet-interactive')];
                const poly = paths.find(p => {
                    const d = (p.getAttribute('d') || '').trim();
                    const r = p.getBoundingClientRect();
                    return d.startsWith('M') && !/[aA]/.test(d) && /z$/i.test(d) && r.width > 25 && r.height > 25;
                });
                if (!poly) return null;
                const r = poly.getBoundingClientRect();
                return { x: r.left + 12, y: r.top + 12 };
            }"""
        )
        assert poly_pt is not None, "Could not locate rendered polygon SVG path on map"
        page.mouse.click(poly_pt["x"], poly_pt["y"])

    vertex = page.locator("#map .polygon-vertex, #map .leaflet-marker-draggable, #map .leaflet-editing-icon").first
    expect(vertex).to_be_visible()
    vbox = vertex.bounding_box()
    assert vbox is not None
    sx = vbox["x"] + vbox["width"] / 2
    sy = vbox["y"] + vbox["height"] / 2
    page.mouse.move(sx, sy)
    page.mouse.down()
    page.mouse.move(sx + 75, sy + 55, steps=6)
    page.mouse.up()

    save_poly_btn = page.locator("#page-map").get_by_role(
        "button", name=re.compile(r"Dokončit|Uložit", re.I)
    ).first
    expect(save_poly_btn).to_be_visible()
    save_poly_btn.click()

    polys_after = session.read_idb_store("polygons")
    assert len(polys_after) == 1
    assert abs(float(polys_after[0]["areaM2"]) - area_before) > 10.0

    del_btn = page.get_by_role("button", name=re.compile(r"Smazat polygon|Smazat oblast|Smazat", re.I)).first
    expect(del_btn).to_be_visible()
    del_btn.click()
    confirm_dlg = locators.app_dialog_modal(page)
    if confirm_dlg.count() > 0 and confirm_dlg.is_visible():
        confirm_dlg.get_by_role("button", name=re.compile(r"Potvrdit|Smazat|Ano", re.I)).first.click()

    # Wait briefly; if no undo toast is active, confirm IDB is emptied cleanly
    toast = locators.toast_shown(page)
    if toast.count() == 0 or toast.get_by_role("button", name=re.compile(r"Zpět", re.I)).count() == 0:
        assert session.read_idb_store("polygons") == []

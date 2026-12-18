"""Tier 1 — Area A5: Finds Gallery, Dimensions/Damage/Tags, Catalog PNG Card & CSV Export (6 tests)."""

from __future__ import annotations

import json
import re
from pathlib import Path

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A5"


def _count_uploaded_photos(dlg: Locator) -> int:
    return int(
        dlg.page.evaluate(
            """() => {
                const modal = document.querySelector('#add-modal.open');
                if (!modal) return 0;
                const roleSelects = [...modal.querySelectorAll('select')].filter(sel =>
                    [...sel.options].some(o => /In situ|Na místě|Proti světlu/i.test(o.textContent || ''))
                );
                const imgs = [...modal.querySelectorAll('img')].filter(img => {
                    if (img.classList.contains('hidden')) return false;
                    const src = img.getAttribute('src') || '';
                    return (src.startsWith('blob:') || src.startsWith('data:image')) && img.complete && img.naturalWidth > 0;
                });
                return Math.max(roleSelects.length, imgs.length);
            }"""
        )
    )


def _wait_for_uploaded_photos(dlg: Locator, target_count: int) -> None:
    dlg.page.wait_for_function(
        """(expected) => {
            const modal = document.querySelector('#add-modal.open');
            if (!modal) return false;
            const visImgs = [...modal.querySelectorAll('img')].filter(img => !img.classList.contains('hidden'));
            const loadedImgs = visImgs.filter(img => {
                const src = img.getAttribute('src') || '';
                return (src.startsWith('blob:') || src.startsWith('data:image')) && img.complete && img.naturalWidth > 0;
            });
            if (visImgs.length > loadedImgs.length) return false;
            const roleSelects = [...modal.querySelectorAll('select')].filter(sel =>
                [...sel.options].some(o => /In situ|Na místě|Proti světlu/i.test(o.textContent || ''))
            );
            if (roleSelects.length > 0) {
                return roleSelects.length >= expected && (visImgs.length === 0 || loadedImgs.length >= expected);
            }
            return loadedImgs.length >= expected;
        }""",
        arg=target_count,
    )


def _upload_photos_to_find_modal(dlg: Locator, files: list[dict]) -> None:
    photo_input = dlg.locator("#find-photo")
    expect(photo_input).to_be_attached()
    prev_count = _count_uploaded_photos(dlg)
    if photo_input.get_attribute("multiple") is not None:
        photo_input.set_input_files(files)
        _wait_for_uploaded_photos(dlg, min(5, prev_count + len(files)))
    else:
        for idx, item in enumerate(files):
            photo_input.set_input_files([item])
            _wait_for_uploaded_photos(dlg, min(5, prev_count + idx + 1))


def _create_find(
    page: Page,
    *,
    name: str,
    weight: str,
    photos: list[dict] | None = None,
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
    if photos:
        _upload_photos_to_find_modal(dlg, photos)
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()


def _trigger_csv_download(page: Page, *, include_coords: bool) -> bytes:
    locators.nav_button(page, "Zápisník").click()

    coord_cb = page.locator("#page-logbook").get_by_role("checkbox", name=re.compile(r"GPS|souřadnic", re.I))
    if coord_cb.count() > 0 and coord_cb.first.is_visible():
        if include_coords:
            coord_cb.first.check()
        else:
            coord_cb.first.uncheck()

    csv_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"CSV|Excel", re.I)).first
    expect(csv_btn).to_be_visible()

    with page.expect_download() as dl_ctx:
        csv_btn.click()
        # Handle optional CSV export confirmation/options modal if one appears
        page.wait_for_timeout(150)
        dlg = locators.open_dialog(page)
        if dlg.count() > 0 and dlg.is_visible():
            dlg_cb = dlg.get_by_role("checkbox", name=re.compile(r"GPS|souřadnic", re.I))
            if dlg_cb.count() > 0:
                if include_coords:
                    dlg_cb.first.check()
                else:
                    dlg_cb.first.uncheck()
            dlg.get_by_role("button", name=re.compile(r"Stáhnout|Export", re.I)).first.click()

    return Path(dl_ctx.value.path()).read_bytes()


@test_case(
    area=AREA,
    tier=1,
    items=(18,),
    description="Multi-photo gallery supports up to 5 photos with assigned roles in IDB and Lightbox switcher.",
)
def test_t1_a5_multi_photo_gallery_5_roles_idb_persistence(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Galerijní ježek 5x")
    dlg.locator("#find-weight").fill("18.2")

    files = [
        sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
        sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
        sample_data.make_upload_file("p3.png", sample_data.SKY_PNG, "image/png"),
        sample_data.make_upload_file("p4.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
        sample_data.make_upload_file("p5.jpg", sample_data.AMBER_JPG, "image/jpeg"),
    ]
    _upload_photos_to_find_modal(dlg, files)

    role_selects = dlg.locator("select").filter(
        has=page.locator("option", has_text=re.compile(r"In situ|Na místě|Proti světlu", re.I))
    )
    expect(role_selects).to_have_count(5)

    role_patterns = [
        r"in situ|na místě",
        r"povrch|skulpt",
        r"proti světlu|prosvíc",
        r"měřítko",
        r"jiné",
    ]
    for idx, pat_str in enumerate(role_patterns):
        sel = role_selects.nth(idx)
        pat = re.compile(pat_str, re.I)
        opts = sel.locator("option")
        chosen = None
        for oidx in range(opts.count()):
            if pat.search(opts.nth(oidx).inner_text()):
                chosen = opts.nth(oidx).get_attribute("value")
                break
        assert chosen is not None, f"Role option {pat_str!r} missing in photo slot {idx}"
        sel.select_option(chosen)

    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    photos_idb = session.read_idb_store("photos")
    assert len(photos_idb) == 5, f"Expected 5 photos in IDB, got {len(photos_idb)}: {photos_idb}"
    for rec in photos_idb:
        assert "_" in str(rec["id"]), f"Expected composite findId_photoUid key, got {rec['id']}"
        assert rec["blobInfo"]["magicHex"].startswith("ffd8ff")
        assert rec["blobInfo"]["size"] > 0

    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds) == 1
    assert len(finds[0].get("photos", [])) == 5

    locators.nav_button(page, "Zápisník").click()
    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()

    lb_text = lb.inner_text()
    assert "5" in lb_text, f"Expected 5-photo counter or gallery switcher in Lightbox: {lb_text}"


@test_case(
    area=AREA,
    tier=1,
    items=(19,),
    description="Finds record LxWxT mm dimensions, damage grade, and custom tags with working tag filter.",
)
def test_t1_a5_dimensions_damage_grade_and_custom_tags(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Měřený kus")
    dlg.locator("#find-weight").fill("15.6")

    dlg.get_by_label(re.compile(r"Délka", re.I)).first.fill("34.5")
    dlg.get_by_label(re.compile(r"Šířka", re.I)).first.fill("21.0")
    dlg.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill("12.2")

    dmg_sel = dlg.locator("select").filter(
        has=page.locator("option", has_text=re.compile(r"100%\s*celotvar|Drobný oťuk", re.I))
    )
    expect(dmg_sel.first).to_be_visible()
    dmg_opts = dmg_sel.first.locator("option")
    picked_dmg = None
    for idx in range(dmg_opts.count()):
        if re.search(r"Drobný oťuk", dmg_opts.nth(idx).inner_text(), re.I):
            picked_dmg = dmg_opts.nth(idx).get_attribute("value")
            break
    assert picked_dmg is not None
    dmg_sel.first.select_option(picked_dmg)

    tags_input = dlg.get_by_label(re.compile(r"Štítky|Tagy", re.I))
    if tags_input.count() == 0:
        tags_input = dlg.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek|Muzejní", re.I))
    expect(tags_input.first).to_be_visible()
    tags_input.first.fill("Ježek, Muzejní")

    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    _create_find(page, name="Běžný úlomek bez tagu", weight="4.0")

    locators.nav_button(page, "Zápisník").click()
    list_el = page.locator("#logbook-list")
    expect(list_el).to_contain_text("Měřený kus")
    list_txt = list_el.inner_text()
    assert re.search(r"34[.,]5", list_txt) and re.search(r"21", list_txt) and re.search(r"12[.,]2", list_txt)
    assert "Drobný oťuk" in list_txt
    assert "Ježek" in list_txt and "Muzejní" in list_txt

    # Filter by tag "Muzejní"
    tag_filter = page.locator("#page-logbook select").filter(
        has=page.locator("option", has_text=re.compile(r"Muzejní", re.I))
    )
    if tag_filter.count() > 0:
        opts = tag_filter.first.locator("option")
        chosen_tag = None
        for oidx in range(opts.count()):
            if re.search(r"Muzejní", opts.nth(oidx).inner_text(), re.I):
                chosen_tag = opts.nth(oidx).get_attribute("value")
                break
        assert chosen_tag is not None
        tag_filter.first.select_option(chosen_tag)
    else:
        page.locator("#find-filter-bar").get_by_role("button", name=re.compile(r"Muzejní", re.I)).first.click()

    expect(list_el).to_contain_text("Měřený kus")
    expect(list_el).not_to_contain_text("Běžný úlomek bez tagu")


@test_case(
    area=AREA,
    tier=1,
    items=(20,),
    description="Catalog card PNG exports at exact 1080x1350 dimensions with rendered specimen data and zero GPS coordinates.",
)
def test_t1_a5_catalog_card_png_dimensions_and_privacy(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    # Center on Chlum (48.8181, 14.5621) via site modal -> Ukázat na mapě
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    site_dlg = locators.site_modal(page)
    expect(site_dlg).to_be_visible()
    site_dlg.locator("#btn-site-to-map").click()
    page.wait_for_timeout(250)

    _create_find(
        page,
        name="Katalogový unikát",
        weight="19.4",
        photos=[sample_data.make_upload_file("emerald.jpg", sample_data.EMERALD_JPG, "image/jpeg")],
    )

    locators.nav_button(page, "Zápisník").click()
    card_btn = page.locator("#logbook-list").get_by_role(
        "button", name=re.compile(r"Katalogová karta|Sbírková karta|Karta", re.I)
    ).first
    expect(card_btn).to_be_visible()

    with page.expect_download() as dl_ctx:
        card_btn.click()
        page.wait_for_timeout(150)
        dlg = locators.open_dialog(page)
        if dlg.count() > 0 and dlg.is_visible():
            dlg_text = dlg.inner_text()
            assert "48.818" not in dlg_text and "14.562" not in dlg_text
            dlg.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()

    png_bytes = Path(dl_ctx.value.path()).read_bytes()
    card_1 = session.verify_catalog_png(
        png_bytes,
        forbidden_substrings=("lat", "lng", "48.818", "14.562", "GPS"),
        expected_width=1080,
        expected_height=1350,
    )
    assert card_1["byte_length"] > 10000, f"Catalog PNG unexpectedly tiny: {card_1}"

    # Export backup, alter ONLY lat/lng to (48.8299, 14.5799) while keeping identical photo/weight/name/date/site,
    # re-import into a clean session, and verify identical rgb_sha256 proves coords were never rasterized onto the canvas
    with page.expect_download() as bkp_dl:
        page.locator("#btn-export-full").click()
    backup_obj = json.loads(Path(bkp_dl.value.path()).read_text(encoding="utf-8"))
    assert isinstance(backup_obj.get("finds"), list) and len(backup_obj["finds"]) == 1
    backup_obj["finds"][0]["lat"] = 48.8299
    backup_obj["finds"][0]["lng"] = 14.5799
    backup_obj["finds"][0]["nearestSite"] = "Chlum - Sever"

    with session.new_session() as s2:
        p2 = s2.open_app()
        locators.nav_button(p2, "Zápisník").click()
        p2.locator("#import-file-input").set_input_files(
            [
                sample_data.make_upload_file(
                    "card_coord_check.json",
                    json.dumps(backup_obj, ensure_ascii=False).encode("utf-8"),
                    "application/json",
                )
            ]
        )
        p2.wait_for_timeout(150)
        imp_dlg = locators.open_dialog(p2)
        if imp_dlg.count() > 0 and imp_dlg.is_visible():
            imp_dlg.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
            p2.wait_for_timeout(120)
            confirm = locators.app_dialog_modal(p2)
            if confirm.count() > 0 and confirm.is_visible():
                confirm.get_by_role("button", name=re.compile(r"Potvrdit|Nahradit|Ano", re.I)).first.click()
            expect(imp_dlg).to_be_hidden()

        expect(p2.locator("#logbook-list")).to_contain_text("Katalogový unikát")
        p2.wait_for_function(
            "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); "
            "return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }"
        )
        card_btn_2 = p2.locator("#logbook-list").get_by_role(
            "button", name=re.compile(r"Katalogová karta|Sbírková karta|Karta", re.I)
        ).first
        with p2.expect_download() as dl_ctx_2:
            card_btn_2.click()
            p2.wait_for_timeout(150)
            dlg_2 = locators.open_dialog(p2)
            if dlg_2.count() > 0 and dlg_2.is_visible():
                dlg_2_text = dlg_2.inner_text()
                assert "48.829" not in dlg_2_text and "14.579" not in dlg_2_text
                dlg_2.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()

        png_bytes_2 = Path(dl_ctx_2.value.path()).read_bytes()
        card_2 = s2.verify_catalog_png(
            png_bytes_2,
            forbidden_substrings=("lat", "lng", "48.829", "14.579", "GPS"),
            expected_width=1080,
            expected_height=1350,
        )
        assert card_1["rgb_sha256"] == card_2["rgb_sha256"], (
            f"Catalog PNG changed when only GPS coords changed ({card_1['rgb_sha256']} != {card_2['rgb_sha256']})"
        )
        s2.assert_clean()


@test_case(
    area=AREA,
    tier=1,
    items=(21,),
    description="CSV export emits UTF-8 BOM, semicolon delimiter, Czech specimen fields, and omits GPS coords when disabled.",
)
def test_t1_a5_csv_export_bom_semicolon_and_no_coords(session: TestSession) -> None:
    page = session.open_app()
    _create_find(page, name="Štěpánovice ježek", weight="12.4")
    _create_find(page, name="Besednice kapka", weight="6.8")

    csv_bytes = _trigger_csv_download(page, include_coords=False)
    rows = session.verify_csv_bytes(csv_bytes, expected_delimiter=";", expect_bom=True, min_rows=3)

    flat = "\n".join(";".join(r) for r in rows)
    assert "Štěpánovice ježek" in flat
    assert "Besednice kapka" in flat
    assert "49.0" not in flat and "14.6" not in flat
    header_joined = ";".join(rows[0]).lower()
    assert "lat" not in header_joined and "lng" not in header_joined and "šířka" not in header_joined


@test_case(
    area=AREA,
    tier=1,
    items=(21,),
    description="CSV export with coords includes GPS coordinates and prefixes dangerous formula chars with apostrophe.",
)
def test_t1_a5_csv_export_with_coords_and_formula_guard(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Zápisník").click()

    page.locator("#import-file-input").set_input_files(
        [
            sample_data.make_upload_file(
                "xss_csv.json",
                sample_data.XSS_AND_CSV_INJECTION_BACKUP_JSON.encode("utf-8"),
                "application/json",
            )
        ]
    )
    imp_dlg = locators.open_dialog(page)
    if imp_dlg.count() > 0 and imp_dlg.is_visible():
        imp_dlg.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(imp_dlg).to_be_hidden()

    expect(page.locator("#logbook-list")).to_contain_text("Chlum - Sever")
    assert page.evaluate("() => window.__xss") is None

    csv_bytes = _trigger_csv_download(page, include_coords=True)
    rows = session.verify_csv_bytes(csv_bytes, expected_delimiter=";", expect_bom=True, min_rows=2)
    data_row = rows[1]
    joined_row = ";".join(data_row)

    assert "48.818" in joined_row and "14.562" in joined_row
    assert any(cell.startswith("'=CMD") for cell in data_row), f"Formula prefix guard missing on =CMD cell: {data_row}"
    assert any(cell.startswith("'+1+1") for cell in data_row), f"Formula prefix guard missing on +1+1 cell: {data_row}"
    assert not any(cell.startswith("'48.818") or cell.startswith("'14.562") for cell in data_row)


@test_case(
    area=AREA,
    tier=1,
    items=(18,),
    description="Editing a multi-photo find allows deleting a photo (cleaning IDB) and changing primary photo order.",
)
def test_t1_a5_remove_and_reorder_gallery_photo_on_edit(session: TestSession) -> None:
    page = session.open_app()
    files = [
        sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
        sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
        sample_data.make_upload_file("p3.png", sample_data.SKY_PNG, "image/png"),
    ]
    _create_find(page, name="Upravovaná galerie", weight="13.7", photos=files)

    assert len(session.read_idb_store("photos")) == 3
    finds_before = session.read_local_storage("vltavinLovecFinds")
    assert len(finds_before[0]["photos"]) == 3
    first_photo_id_before = finds_before[0]["photos"][0]["photoId"]

    locators.nav_button(page, "Zápisník").click()
    page.locator("[data-find-action='edit']").first.click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()

    # Delete the 2nd photo slot
    remove_btns = dlg.get_by_role("button", name=re.compile(r"Odebrat|Smazat fotku|Odstranit", re.I))
    assert remove_btns.count() >= 2, f"Expected per-photo delete buttons, found {remove_btns.count()}"
    remove_btns.nth(1).click()

    # Reorder remaining 2nd photo to become primary (promote / move up / set primary)
    reorder_btns = dlg.get_by_role("button", name=re.compile(r"Hlavní|Nahoru|Dopředu|Posunout", re.I))
    assert reorder_btns.count() >= 1, "Expected photo reorder / set-primary button in gallery editor"
    reorder_btns.last.click()

    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    photos_after = session.read_idb_store("photos")
    assert len(photos_after) == 2, f"Deleted photo must be removed from IDB, got {len(photos_after)}"

    finds_after = session.read_local_storage("vltavinLovecFinds")
    assert len(finds_after[0]["photos"]) == 2
    assert finds_after[0]["photos"][0]["photoId"] != first_photo_id_before

    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()
    expect(lb).to_contain_text("2")

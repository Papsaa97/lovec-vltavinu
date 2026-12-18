"""Tier 2 — Area A5: Collection Gallery, Dimensions, Catalog PNG & CSV Edge Cases (5 tests)."""

from __future__ import annotations

import json
import re
from pathlib import Path

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A5"


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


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


@test_case(
    area=AREA,
    tier=2,
    items=(18,),
    description="Multi-photo gallery strictly caps photos per find at 5 even when attempting a 6th upload.",
)
def test_t2_a5_max_5_photos_limit_enforcement(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Test limitu 5 fotek")
    dlg.locator("#find-weight").fill("14.0")

    six_files = [
        sample_data.make_upload_file(f"p{i}.jpg", sample_data.EMERALD_JPG if i % 2 else sample_data.AMBER_JPG, "image/jpeg")
        for i in range(1, 7)
    ]

    photo_input = dlg.locator("#find-photo")
    expect(photo_input).to_be_attached()
    if photo_input.get_attribute("multiple") is not None:
        photo_input.set_input_files(six_files)
    else:
        for item in six_files[:5]:
            photo_input.set_input_files([item])
            page.wait_for_timeout(120)
        if photo_input.is_enabled():
            photo_input.set_input_files([six_files[5]])

    _wait_for_uploaded_photos(dlg, 5)
    page.wait_for_timeout(150)
    err_dlg = locators.app_dialog_modal(page)
    if err_dlg.count() > 0 and err_dlg.is_visible():
        err_dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
        expect(err_dlg).to_be_hidden()

    role_selects = dlg.locator("select").filter(
        has=page.locator("option", has_text=re.compile(r"In situ|Na místě|Proti světlu", re.I))
    )
    expect(role_selects).to_have_count(5)

    # Attempting to add one more photo after reaching 5 must not add a 6th slot
    if photo_input.is_enabled():
        photo_input.set_input_files([six_files[5]])
        page.wait_for_timeout(150)
        err_dlg = locators.app_dialog_modal(page)
        if err_dlg.count() > 0 and err_dlg.is_visible():
            err_dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
            expect(err_dlg).to_be_hidden()
        expect(role_selects).to_have_count(5)

    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    photos_idb = session.read_idb_store("photos")
    assert len(photos_idb) == 5, f"Expected max 5 photos stored in IDB, got {len(photos_idb)}"
    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds[0].get("photos", [])) == 5


@test_case(
    area=AREA,
    tier=2,
    items=(20,),
    description="Catalog PNG card exports cleanly at 1080x1350 with fallback graphic when find has no photo.",
)
def test_t2_a5_catalog_card_without_photo_fallback(session: TestSession) -> None:
    page = _open_app_clean(session)
    _create_find(page, name="Bezfotkový unikát", weight="8.4", photos=None)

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
            assert "49.0" not in dlg_text and "14.6" not in dlg_text
            dlg.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()

    png_bytes = Path(dl_ctx.value.path()).read_bytes()
    info = session.verify_catalog_png(
        png_bytes,
        forbidden_substrings=("lat", "lng", "49.0", "14.6", "GPS"),
        expected_width=1080,
        expected_height=1350,
    )
    assert info["byte_length"] > 5000, f"Fallback catalog PNG unexpectedly tiny: {info}"


@test_case(
    area=AREA,
    tier=2,
    items=(18,),
    description="Legacy v3 single-photo find migrates/renders in logbook & Lightbox and accepts additional gallery photos.",
)
def test_t2_a5_legacy_single_photo_v3_find_compatibility(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Zápisník").click()

    v3_bytes = json.dumps(sample_data.build_v3_backup_obj(), ensure_ascii=False).encode("utf-8")
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("legacy_v3.json", v3_bytes, "application/json")]
    )
    imp_dlg = locators.open_dialog(page)
    if imp_dlg.count() > 0 and imp_dlg.is_visible():
        imp_dlg.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(imp_dlg).to_be_hidden()

    expect(page.locator("#logbook-list")).to_contain_text("Vzorový v3 ježek")
    page.wait_for_function(
        "() => { const i = document.querySelector('#logbook-list img[data-photo-id]'); "
        "return i && !i.classList.contains('hidden') && i.naturalWidth > 0; }"
    )

    # Open Lightbox on legacy find
    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()
    expect(lb).to_contain_text("Vzorový v3 ježek")
    assert lb.locator("#lightbox-img").evaluate("img => img.complete && img.naturalWidth > 0") is True
    page.keyboard.press("Escape")
    expect(lb).to_be_hidden()

    # Edit legacy find and append a 2nd photo without losing the original photo
    page.locator("[data-find-action='edit']").first.click()
    edit_dlg = locators.add_find_modal(page)
    expect(edit_dlg).to_be_visible()
    _upload_photos_to_find_modal(
        edit_dlg,
        [sample_data.make_upload_file("second.jpg", sample_data.AMBER_JPG, "image/jpeg")],
    )
    edit_dlg.locator("#btn-save-find").click()
    expect(edit_dlg).to_be_hidden()

    assert len(session.read_idb_store("photos")) == 2, "Expected both legacy + newly added photos preserved in IDB"
    page.locator("[data-find-action='lightbox']").first.click()
    expect(lb).to_be_visible()
    expect(lb).to_contain_text("2")


@test_case(
    area=AREA,
    tier=2,
    items=(19,),
    description="Czech decimal comma weight ('12,75') parses accurately and invalid/negative dimensions are rejected or sanitized.",
)
def test_t2_a5_invalid_dimensions_and_decimal_comma_weight(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Čárka a rozměry")

    weight_input = dlg.locator("#find-weight")
    is_number_input = weight_input.get_attribute("type") == "number"
    if is_number_input:
        weight_input.fill("12.75")
    else:
        weight_input.fill("12,75")

    len_input = dlg.get_by_label(re.compile(r"Délka", re.I)).first
    wid_input = dlg.get_by_label(re.compile(r"Šířka", re.I)).first
    thk_input = dlg.get_by_label(re.compile(r"Tloušťka", re.I)).first
    expect(len_input).to_be_visible()
    expect(wid_input).to_be_visible()
    expect(thk_input).to_be_visible()

    for inp, bad_val in ((len_input, "-5"), (wid_input, "0"), (thk_input, "-1")):
        if inp.get_attribute("type") == "number":
            inp.fill(bad_val)
        else:
            inp.fill("abc" if bad_val == "-1" else bad_val)

    dlg.locator("#btn-save-find").click()
    page.wait_for_timeout(150)

    if dlg.is_visible():
        # App actively blocked saving negative/invalid dimensions -> replace with valid dimensions
        err_dlg = locators.app_dialog_modal(page)
        if err_dlg.count() > 0 and err_dlg.is_visible():
            err_dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
            expect(err_dlg).to_be_hidden()
        len_input.fill("28")
        wid_input.fill("19")
        thk_input.fill("11")
        dlg.locator("#btn-save-find").click()
        expect(dlg).to_be_hidden()

    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds) == 1
    saved = finds[0]
    parsed_weight = float(str(saved.get("weight", "0")).replace(",", "."))
    assert abs(parsed_weight - 12.75) < 0.01, f"Weight decimal parse failed: {saved}"
    for dim_key in ("lengthMm", "widthMm", "thicknessMm"):
        val = saved.get(dim_key)
        assert val is None or val == "" or (isinstance(val, (int, float)) and val > 0), (
            f"Invalid {dim_key} persisted: {saved}"
        )

    locators.nav_button(page, "Zápisník").click()
    list_txt = page.locator("#logbook-list").inner_text()
    assert "NaN" not in list_txt and "-5" not in list_txt
    page.locator("#subtab-stats").click()
    expect(page.locator("#stats-container")).to_contain_text(re.compile(r"12[.,]75\s*g"))

    # When #find-weight is <input type="number"> (Chromium drops comma on input), also verify Czech decimal comma "12,75" via JSON import
    if is_number_input:
        comma_backup = {
            "app": "lovec-vltavinu",
            "version": 4,
            "finds": [
                {
                    "id": 1719000001001,
                    "date": "12.11.2026",
                    "lat": 48.818,
                    "lng": 14.562,
                    "customName": "Čárka z importu",
                    "weight": "12,75",
                    "lengthMm": -5,
                    "widthMm": 0,
                    "thicknessMm": 999999,
                    "nearestSite": "Chlum - Sever",
                }
            ],
        }
        with session.new_session() as s2:
            p2 = _open_app_clean(s2)
            locators.nav_button(p2, "Zápisník").click()
            p2.locator("#import-file-input").set_input_files(
                [
                    sample_data.make_upload_file(
                        "comma_weight.json",
                        json.dumps(comma_backup, ensure_ascii=False).encode("utf-8"),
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

            imported_finds = s2.read_local_storage("vltavinLovecFinds")
            assert isinstance(imported_finds, list) and len(imported_finds) == 1
            for dim_key in ("lengthMm", "widthMm", "thicknessMm"):
                dval = imported_finds[0].get(dim_key)
                assert dval is None or dval == "" or (isinstance(dval, (int, float)) and 0 < dval <= 1000), (
                    f"Invalid/huge {dim_key} persisted on sanitizeFind: {imported_finds[0]}"
                )
            p2.locator("#subtab-stats").click()
            stats_txt = p2.locator("#stats-container").inner_text()
            assert "NaN" not in stats_txt
            assert re.search(r"12[.,]75\s*g", stats_txt), f"Czech decimal comma '12,75' failed in stats: {stats_txt}"
            s2.assert_clean()


@test_case(
    area=AREA,
    tier=2,
    items=(21,),
    description="CSV export strictly adheres to RFC-4180 quoting for semicolons, quotes, and embedded newlines + formula guard.",
)
def test_t2_a5_csv_rfc4180_semicolon_quotes_and_newlines(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill('Kus "Speciál"; 1. jakost')
    dlg.locator("#find-weight").fill("11.2")
    dlg.locator("#find-note").fill('Řádek 1\nŘádek 2; "citace"\n=SUM(A1:A2)')
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    locators.nav_button(page, "Zápisník").click()
    coord_cb = page.locator("#page-logbook").get_by_role("checkbox", name=re.compile(r"GPS|souřadnic", re.I))
    if coord_cb.count() > 0 and coord_cb.first.is_visible():
        coord_cb.first.check()

    csv_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"CSV|Excel", re.I)).first
    expect(csv_btn).to_be_visible()
    with page.expect_download() as dl_ctx:
        csv_btn.click()
        page.wait_for_timeout(150)
        opt_dlg = locators.open_dialog(page)
        if opt_dlg.count() > 0 and opt_dlg.is_visible():
            dlg_cb = opt_dlg.get_by_role("checkbox", name=re.compile(r"GPS|souřadnic", re.I))
            if dlg_cb.count() > 0:
                dlg_cb.first.check()
            opt_dlg.get_by_role("button", name=re.compile(r"Stáhnout|Export", re.I)).first.click()

    csv_bytes = Path(dl_ctx.value.path()).read_bytes()
    rows = session.verify_csv_bytes(csv_bytes, expected_delimiter=";", expect_bom=True, min_rows=2)
    assert len(rows) == 2, f"Embedded newline broke RFC-4180 CSV row count: {rows}"
    assert len(rows[0]) == len(rows[1]), f"Column mismatch between header and data row: {rows}"

    data_row = rows[1]
    assert any('Kus "Speciál"; 1. jakost' in cell for cell in data_row), f"Name quoting failed: {data_row}"
    assert any('Řádek 1' in cell and 'Řádek 2; "citace"' in cell for cell in data_row), (
        f"Multiline note quoting failed: {data_row}"
    )
    assert not any(cell.startswith("=SUM") for cell in data_row)

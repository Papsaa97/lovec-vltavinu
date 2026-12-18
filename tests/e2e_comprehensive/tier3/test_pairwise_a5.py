"""Tier 3 — Pairwise E2E Tests Touching Area A5 (A5+A6 through A5+A9, 4 tests)."""

from __future__ import annotations

import math
import re
from pathlib import Path

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case


def _upload_photos(dlg: Locator, files: list[dict]) -> None:
    photo_input = dlg.locator("#find-photo")
    expect(photo_input).to_be_attached()
    expected = len(files)
    if expected == 0:
        return
    if photo_input.get_attribute("multiple") is not None:
        photo_input.set_input_files(files)
        dlg.page.wait_for_function(
            """(expected) => {
                const modal = document.querySelector('#add-modal.open');
                if (!modal) return false;
                const readyImgs = [...modal.querySelectorAll('img')].filter((img) => {
                    const st = getComputedStyle(img);
                    const src = img.getAttribute('src') || '';
                    return !img.classList.contains('hidden')
                        && st.display !== 'none'
                        && (src.startsWith('blob:') || src.startsWith('data:'))
                        && img.complete
                        && img.naturalWidth > 0;
                });
                if (expected <= 1) return readyImgs.length >= 1;
                const roleSelects = [...modal.querySelectorAll('select')].filter((sel) =>
                    [...sel.options].some((o) => /in situ|na místě|proti světlu|povrch|měřítko/i.test(o.textContent || ''))
                );
                return readyImgs.length >= expected && (roleSelects.length === 0 || roleSelects.length >= expected);
            }""",
            arg=expected,
        )
    else:
        for idx, item in enumerate(files):
            prev_srcs = dlg.page.evaluate(
                """() => {
                    const modal = document.querySelector('#add-modal.open');
                    if (!modal) return '[]';
                    return JSON.stringify([...modal.querySelectorAll('img')]
                        .filter(i => !i.classList.contains('hidden') && (i.getAttribute('src') || ''))
                        .map(i => i.getAttribute('src') || ''));
                }"""
            )
            photo_input.set_input_files([item])
            dlg.page.wait_for_function(
                """([minCount, prevJson]) => {
                    const modal = document.querySelector('#add-modal.open');
                    if (!modal) return false;
                    const readyImgs = [...modal.querySelectorAll('img')].filter((img) => {
                        const st = getComputedStyle(img);
                        const src = img.getAttribute('src') || '';
                        return !img.classList.contains('hidden')
                            && st.display !== 'none'
                            && (src.startsWith('blob:') || src.startsWith('data:'))
                            && img.complete
                            && img.naturalWidth > 0;
                    });
                    if (readyImgs.length >= minCount) return true;
                    const curJson = JSON.stringify(readyImgs.map(i => i.getAttribute('src') || ''));
                    return readyImgs.length >= 1 && curJson !== prevJson;
                }""",
                arg=[idx + 1, prev_srcs],
            )


def _create_rich_find(
    page: Page,
    *,
    name: str,
    weight: str,
    dims: tuple[str, str, str] | None = None,
    tags_text: str | None = None,
    photos: list[dict] | None = None,
    use_gps: bool = False,
    expected_gps_prefix: str | None = None,
) -> None:
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    if use_gps:
        dlg.locator("#btn-loc-gps").click()
    else:
        dlg.locator("#btn-loc-cross").click()
    if expected_gps_prefix:
        expect(dlg.locator("#location-status")).to_contain_text(expected_gps_prefix)
    dlg.locator("#find-name").fill(name)
    dlg.locator("#find-weight").fill(weight)
    if dims:
        dlg.get_by_label(re.compile(r"Délka", re.I)).first.fill(dims[0])
        dlg.get_by_label(re.compile(r"Šířka", re.I)).first.fill(dims[1])
        dlg.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill(dims[2])
    if tags_text:
        tags_inp = dlg.get_by_label(re.compile(r"Štítky|Tagy", re.I))
        if tags_inp.count() == 0:
            tags_inp = dlg.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek", re.I))
        tags_inp.first.fill(tags_text)
    if photos:
        _upload_photos(dlg, photos)
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()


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
    area="A5+A6",
    tier=3,
    items=(18, 19, 22),
    description="Multi-photo tagged finds with dimensions aggregate into Statistiky charts/leaderboard/heatmap and update live on edit.",
)
def test_t3_a5_a6_multi_photo_tagged_finds_drive_stats_charts_and_heatmap(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    locators.site_modal(page).locator("#btn-site-to-map").click()
    page.wait_for_timeout(250)

    _create_rich_find(
        page,
        name="Statistický ježek 1",
        weight="15.0",
        dims=("30", "20", "12"),
        tags_text="Ježek, Muzejní",
        photos=[
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
        ],
    )
    _create_rich_find(page, name="Statistický kus 2", weight="5.0", tags_text="Na výměnu")

    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_contain_text("20")
    expect(stats).to_contain_text("Chlum - Sever")

    # Edit second find weight 5.0 -> 10.0 and confirm live stats refresh
    page.locator("#subtab-finds").click()
    page.locator("[data-find-action='edit']").first.click()
    edlg = locators.add_find_modal(page)
    edlg.locator("#find-weight").fill("10.0")
    edlg.locator("#btn-save-find").click()
    expect(edlg).to_be_hidden()

    page.locator("#subtab-stats").click()
    expect(stats).to_contain_text("25")

    locators.nav_button(page, "Mapa").click()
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


@test_case(
    area="A5+A7",
    tier=3,
    items=(18, 19, 25, 27),
    description="Tagged multi-photo find on a private site matches ASCII diacritic search and survives factory database reset.",
)
def test_t3_a5_a7_tagged_gallery_finds_matched_by_diacritic_search_and_private_site_link(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-new-site").click()
    form = locators.site_form_modal(page)
    expect(form).to_be_visible()
    form.locator("#site-name").fill("Tajná lokalita Řež")
    form.locator("#site-lat").fill("48.8300")
    form.locator("#site-lng").fill("14.5400")
    priv_cb = form.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    form.locator("#btn-save-site").click()
    expect(form).to_be_hidden()

    _create_rich_find(
        page,
        name="Štěpánovický ježek",
        weight="13.4",
        dims=("31", "19", "11"),
        tags_text="Muzejní",
        photos=[
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
        ],
    )

    locators.nav_button(page, "Zápisník").click()
    page.locator("#find-search-input").fill("stepanovicky")
    expect(page.locator("#logbook-list")).to_contain_text("Štěpánovický ježek")

    tag_filter = page.locator("#page-logbook select").filter(
        has=page.locator("option", has_text=re.compile(r"Muzejní", re.I))
    )
    if tag_filter.count() > 0:
        opts = tag_filter.first.locator("option")
        for idx in range(opts.count()):
            if re.search(r"Muzejní", opts.nth(idx).inner_text(), re.I):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    tag_filter.first.select_option(val)
                    break
    expect(page.locator("#logbook-list")).to_contain_text("Štěpánovický ježek")

    # Non-destructive factory reset preserves private site, multi-photo IDB blobs & tags
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-reset-db").click()
    cdlg = locators.app_dialog_modal(page)
    expect(cdlg).to_be_visible()
    cdlg.get_by_role("button", name=re.compile(r"Potvrdit|Obnovit|Reset|Ano", re.I)).first.click()
    expect(cdlg).to_be_hidden()

    priv_sites = session.read_local_storage("vltavinPrivateSites_v1")
    assert isinstance(priv_sites, list) and any(s.get("name") == "Tajná lokalita Řež" for s in priv_sites)
    assert len(session.read_idb_store("photos")) == 2


@test_case(
    area="A5+A8",
    tier=3,
    items=(18, 20, 28, 29, 30),
    description="Multi-photo gallery, dimensions, and tags respect Private Mode, export GPS-free PNG card, and merge cleanly via ZIP.",
)
def test_t3_a5_a8_multi_photo_gallery_zip_merge_private_mode_and_card_privacy(session: TestSession) -> None:
    page = session.open_app()
    _create_rich_find(
        page,
        name="Archivní trojfoto kus",
        weight="18.9",
        dims=("36", "24", "13"),
        tags_text="Ježek, Sběratelský",
        photos=[
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
            sample_data.make_upload_file("p3.png", sample_data.SKY_PNG, "image/png"),
        ],
    )

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).not_to_contain_text("Archivní trojfoto kus")

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).to_contain_text("Archivní trojfoto kus")

    # Export 1080x1350 catalog card without GPS
    card_btn = page.locator("#logbook-list").get_by_role(
        "button", name=re.compile(r"Katalogová karta|Sbírková karta|Karta", re.I)
    ).first
    with page.expect_download() as dl_png:
        card_btn.click()
        page.wait_for_timeout(200)
        dlg = locators.open_dialog(page)
        if dlg.count() > 0 and dlg.is_visible():
            dlg.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()
    png_bytes = Path(dl_png.value.path()).read_bytes()
    card_info_1 = session.verify_catalog_png(
        png_bytes,
        forbidden_substrings=("49.0", "14.6", "48.818", "14.562", "lat", "lng", "GPS"),
    )

    # Export ZIP containing 3 JPEG photos + metadata
    zip_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"\.zip|ZIP", re.I)).first
    with page.expect_download() as dl_zip:
        zip_btn.click()
    zip_bytes = Path(dl_zip.value.path()).read_bytes()
    zinfo = sample_data.inspect_zip_bytes(zip_bytes)
    assert len(zinfo["photos"]) == 3
    assert zinfo["data"]["finds"][0].get("lengthMm") == 36

    with session.new_session() as s2:
        p2 = s2.open_app()
        _create_rich_find(p2, name="Lokální kus v s2", weight="4.2")
        locators.nav_button(p2, "Zápisník").click()
        p2.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file("merge.zip", zip_bytes, "application/zip")]
        )
        imp = locators.import_options_modal(p2)
        expect(imp).to_be_visible()
        imp.get_by_role("button", name=re.compile(r"Sloučit nové záznamy|Sloučit", re.I)).first.click()
        expect(imp).to_be_hidden()

        expect(p2.locator("#logbook-list")).to_contain_text("Lokální kus v s2")
        expect(p2.locator("#logbook-list")).to_contain_text("Archivní trojfoto kus")
        assert len(s2.read_idb_store("photos")) == 3
        s2.assert_clean()

    # Coordinate-invariance check across two different GPS coordinates in the same region
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    session.set_gps_default(49.0012, 14.6012, 5.0)
    page.locator("#btn-locate").click()
    page.wait_for_function("() => document.querySelector('#btn-locate')?.classList.contains('gps-active')")
    session.emit_gps(49.0012, 14.6012, 5.0)
    _create_rich_find(
        page,
        name="Archivní trojfoto kus",
        weight="18.9",
        dims=("36", "24", "13"),
        tags_text="Ježek, Sběratelský",
        photos=[
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
            sample_data.make_upload_file("p3.png", sample_data.SKY_PNG, "image/png"),
        ],
        use_gps=True,
        expected_gps_prefix="49.0012",
    )
    saved_finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(saved_finds, list) and len(saved_finds) == 2
    assert abs(float(saved_finds[0]["lat"]) - float(saved_finds[1]["lat"])) > 0.0005

    locators.nav_button(page, "Zápisník").click()
    card_btn_2 = page.locator("#logbook-list").get_by_role(
        "button", name=re.compile(r"Katalogová karta|Sbírková karta|Karta", re.I)
    ).first
    with page.expect_download() as dl_png_2:
        card_btn_2.click()
        page.wait_for_timeout(200)
        dlg2 = locators.open_dialog(page)
        if dlg2.count() > 0 and dlg2.is_visible():
            dlg2.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()
    png_bytes_2 = Path(dl_png_2.value.path()).read_bytes()
    card_info_2 = session.verify_catalog_png(
        png_bytes_2,
        forbidden_substrings=("49.001", "14.601", "49.0", "14.6", "lat", "lng", "GPS"),
    )
    assert card_info_1["rgb_sha256"] == card_info_2["rgb_sha256"], (
        "Catalog PNG pixels must remain coordinate-invariant across different GPS coords in the same region"
    )


@test_case(
    area="A5+A9",
    tier=3,
    items=(18, 33, 38, 43),
    description="Multi-photo gallery switches inside Lightbox with 2-finger pinch-zoom and restores all 3 IDB blobs via 5s Undo delete.",
)
def test_t3_a5_a9_gallery_lightbox_pinch_zoom_role_switching_and_undo_delete(session: TestSession) -> None:
    page = session.open_app()
    _create_rich_find(
        page,
        name="Pinch galerie 3x",
        weight="12.9",
        photos=[
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
            sample_data.make_upload_file("p3.png", sample_data.SKY_PNG, "image/png"),
        ],
    )

    locators.nav_button(page, "Zápisník").click()
    page.wait_for_function(
        "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && img.naturalWidth > 0; }"
    )
    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()
    expect(lb).to_contain_text("3")

    page.wait_for_function(
        "() => { const i = document.querySelector('#lightbox-img'); return Boolean(i && i.getAttribute('src') && i.complete && i.naturalWidth > 0); }"
    )
    src_before = lb.locator("#lightbox-img").get_attribute("src") or ""

    next_btn = lb.locator("#btn-lightbox-next")
    if next_btn.count() > 0 and next_btn.is_visible():
        next_btn.click()
    else:
        thumbs = lb.locator(
            "[data-lightbox-index], [data-lightbox-photo], [data-photo-index], [data-photo-idx], "
            "#lightbox-thumbs button, #lightbox-gallery button, #lightbox-thumbs img, #lightbox-gallery img"
        )
        if thumbs.count() < 2:
            thumbs = lb.locator("button:has(img)")
        assert thumbs.count() >= 2, (
            "Expected visible #btn-lightbox-next or >= 2 Lightbox gallery thumbnails to switch photos"
        )
        thumbs.nth(1).click()

    page.wait_for_function(
        """(prevSrc) => {
            const img = document.querySelector('#lightbox-img');
            if (!img) return false;
            const cur = img.getAttribute('src') || '';
            return Boolean(cur && cur !== prevSrc && img.complete && img.naturalWidth > 0);
        }""",
        arg=src_before,
    )
    if re.search(r"\b\d+\s*/\s*3\b", lb.inner_text()):
        expect(lb).to_contain_text(re.compile(r"\b2\s*/\s*3\b"))

    area_box = lb.locator("#lightbox-touch-area").bounding_box()
    assert area_box is not None
    cx, cy = area_box["x"] + area_box["width"] / 2, area_box["y"] + area_box["height"] / 2
    page.evaluate(
        """([cx, cy]) => {
            const area = document.querySelector('#lightbox-touch-area');
            const fire = (type, id, x, y) => area.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, isPrimary: id === 1
            }));
            fire('pointerdown', 1, cx - 15, cy);
            fire('pointerdown', 2, cx + 15, cy);
            for (const d of [45, 80]) { fire('pointermove', 1, cx - d, cy); fire('pointermove', 2, cx + d, cy); }
            fire('pointerup', 1, cx - 80, cy);
            fire('pointerup', 2, cx + 80, cy);
        }""",
        [cx, cy],
    )
    scale = float(
        page.evaluate(
            """() => {
                const m = getComputedStyle(document.querySelector('#lightbox-img')).transform;
                if (!m || m === 'none') return 1;
                const match = m.match(/matrix\\(([^)]+)\\)/);
                if (!match) return 1;
                const p = match[1].split(',').map(Number);
                return Math.hypot(p[0], p[1]);
            }"""
        )
    )
    assert scale > 1.4
    page.keyboard.press("Escape")
    expect(lb).to_be_hidden()

    page.locator("[data-find-action='delete']").first.click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    assert session.native_dialogs == []
    confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    toast.get_by_role("button", name=re.compile(r"Zpět", re.I)).click()

    expect(page.locator("#logbook-list")).to_contain_text("Pinch galerie 3x")
    assert len(session.read_idb_store("photos")) == 3

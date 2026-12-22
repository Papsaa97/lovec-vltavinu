"""Tier 1 — Area A8: Private/Panic Mode, ZIP Archive, Merge/Replace Import, Cloud Sync UI & App Lock (6 tests)."""

from __future__ import annotations

import json
import re
from pathlib import Path

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A8"


def _create_find(page: Page, name: str, weight: str, photo: dict | None = None) -> None:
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


def _import_file(page: Page, filename: str, data: bytes, mime: str, mode_re: str | None = None) -> None:
    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files([sample_data.make_upload_file(filename, data, mime)])
    modal = locators.import_options_modal(page)
    if mode_re is not None:
        expect(modal).to_be_visible()
        modal.get_by_role("button", name=re.compile(mode_re, re.I)).first.click()
        # Handle optional secondary confirmation for Replace
        page.wait_for_timeout(150)
        confirm = locators.app_dialog_modal(page)
        if confirm.count() > 0 and confirm.is_visible():
            confirm.get_by_role("button", name=re.compile(r"Potvrdit|Nahradit|Ano", re.I)).first.click()
        expect(modal).to_be_hidden()


def _open_cloud_or_settings(page: Page, prefer_pattern: str) -> Locator:
    direct = page.get_by_role("button", name=re.compile(prefer_pattern, re.I))
    if direct.count() > 0 and direct.first.is_visible():
        direct.first.click()
        dlg = locators.open_dialog(page)
        expect(dlg).to_be_visible()
        locators.expand_settings(dlg)
        return dlg
    locators.nav_button(page, "Domů").click()
    settings_btn = page.get_by_role("button", name=re.compile(r"Nastavení|Zabezpečení|Cloud", re.I)).first
    expect(settings_btn).to_be_visible()
    settings_btn.click()
    dlg = locators.open_dialog(page)
    expect(dlg).to_be_visible()
    locators.expand_settings(dlg)
    return dlg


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
    assert sw.count() > 0, "Private/Panic mode toggle not found"
    sw.first.click()


@test_case(
    area=AREA,
    tier=1,
    items=(28,),
    description="Private/Panic mode masks finds, private sites, tracks, polygons, and Home KPIs and restores cleanly.",
)
def test_t1_a8_private_panic_mode_masks_all_personal_data_and_restores(session: TestSession) -> None:
    page = session.open_app()
    backup_bytes = json.dumps(sample_data.build_v4_backup_obj(), ensure_ascii=False).encode("utf-8")
    _import_file(page, "v4.json", backup_bytes, "application/json", r"Nahradit vše|Sloučit")

    locators.nav_button(page, "Domů").click()
    expect(page.locator("#total-finds-home")).to_have_text("1")

    _toggle_private_mode(page)

    assert page.locator("#total-finds-home").inner_text().strip() != "1"
    assert "16.8" not in page.locator("#total-weight-home").inner_text()

    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).not_to_contain_text("Importovaný v4 kus")
    page.locator("#subtab-tracks").click()
    expect(page.locator("#tracks-list")).not_to_contain_text("Výprava Chlum – Import")

    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#sites-list-container")).not_to_contain_text("Soukromé pole Věžovatá")

    # Restore Private Mode off
    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)

    expect(page.locator("#total-finds-home")).to_have_text("1")
    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).to_contain_text("Importovaný v4 kus")
    page.locator("#subtab-tracks").click()
    expect(page.locator("#tracks-list")).to_contain_text("Výprava Chlum – Import")


@test_case(
    area=AREA,
    tier=1,
    items=(29,),
    description="ZIP export builds valid archive with data.json, JPEG photos/*.jpg, and tracks/*.gpx and round-trips into clean context.",
)
def test_t1_a8_zip_export_contains_data_photos_and_gpx_roundtrip(session: TestSession) -> None:
    page = session.open_app()

    # Record a real 3-point track
    locators.nav_button(page, "Mapa").click()
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 5.0)
    session.emit_gps(48.8190, 14.5625, 5.0)
    session.emit_gps(48.8200, 14.5630, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")
    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()

    # Create a find with real JPEG photo
    _create_find(
        page,
        "ZIP unikát",
        "14.6",
        sample_data.make_upload_file("emerald.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
    )

    locators.nav_button(page, "Zápisník").click()
    zip_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"\.zip|ZIP", re.I)).first
    expect(zip_btn).to_be_visible()

    with page.expect_download() as dl_ctx:
        zip_btn.click()
    zip_bytes = Path(dl_ctx.value.path()).read_bytes()

    zinfo = sample_data.inspect_zip_bytes(zip_bytes)
    assert zinfo["data"].get("version") == 4
    assert len(zinfo["data"].get("finds", [])) == 1
    assert zinfo["data"]["finds"][0]["customName"] == "ZIP unikát"
    assert len(zinfo["data"].get("tracks", [])) == 1
    assert len(zinfo["photos"]) >= 1
    for raw_img in zinfo["photos"].values():
        assert raw_img.startswith(b"\xff\xd8\xff"), "Expected JPEG photo inside photos/ in ZIP"
    assert len(zinfo["tracks"]) >= 1
    assert any("<trkpt " in xml for xml in zinfo["tracks_xml"].values())

    # Round-trip into an isolated clean BrowserContext
    with session.new_session() as s2:
        p2 = s2.open_app()
        _import_file(p2, "zaloha.zip", zip_bytes, "application/zip", r"Nahradit vše|Sloučit")
        expect(p2.locator("#logbook-list")).to_contain_text("ZIP unikát")
        p2.wait_for_function(
            "() => { const i = document.querySelector('#logbook-list img[data-photo-id]'); "
            "return i && !i.classList.contains('hidden') && i.naturalWidth > 0; }"
        )
        assert len(s2.read_idb_store("photos")) >= 1
        assert len(s2.read_idb_store("tracks")) == 1
        s2.assert_clean()


@test_case(
    area=AREA,
    tier=1,
    items=(30,),
    description="Import Merge preserves existing finds, adds imported items, and deduplicates on repeated import.",
)
def test_t1_a8_import_merge_preserves_existing_and_deduplicates(session: TestSession) -> None:
    page = session.open_app()
    _create_find(page, "Stávající nález", "11.0")

    v4_obj = sample_data.build_v4_backup_obj()
    zip_bytes = sample_data.build_test_zip(
        v4_obj,
        photos={
            f"{v4_obj['finds'][0]['id']}_p1.jpg": sample_data.EMERALD_JPG,
            f"{v4_obj['finds'][0]['id']}_p2.jpg": sample_data.AMBER_JPG,
        },
    )

    _import_file(page, "merge1.zip", zip_bytes, "application/zip", r"Sloučit nové záznamy|Sloučit")

    list_el = page.locator("#logbook-list")
    expect(list_el).to_contain_text("Stávající nález")
    expect(list_el).to_contain_text("Importovaný v4 kus")
    finds_after_1 = session.read_local_storage("vltavinLovecFinds")
    assert len(finds_after_1) == 2
    assert len(session.read_idb_store("tracks")) == 1
    assert len(session.read_idb_store("polygons")) == 1

    # Re-import identical archive with Merge -> must deduplicate cleanly
    _import_file(page, "merge2.zip", zip_bytes, "application/zip", r"Sloučit nové záznamy|Sloučit")

    finds_after_2 = session.read_local_storage("vltavinLovecFinds")
    assert len(finds_after_2) == 2, f"Expected deduplicated 2 finds, got {len(finds_after_2)}"
    assert len(session.read_idb_store("tracks")) == 1
    assert len(session.read_idb_store("polygons")) == 1


@test_case(
    area=AREA,
    tier=1,
    items=(30,),
    description="Import Replace ('Nahradit vše') overwrites previous finds and restores imported v4 collection.",
)
def test_t1_a8_import_replace_overwrites_previous_collection(session: TestSession) -> None:
    page = session.open_app()
    _create_find(page, "Starý nález k přepsání", "5.0")

    v4_json = json.dumps(sample_data.build_v4_backup_obj(), ensure_ascii=False).encode("utf-8")
    _import_file(page, "replace.json", v4_json, "application/json", r"Nahradit vše")

    list_el = page.locator("#logbook-list")
    expect(list_el).to_contain_text("Importovaný v4 kus")
    expect(list_el).not_to_contain_text("Starý nález k přepsání")
    finds = session.read_local_storage("vltavinLovecFinds")
    assert len(finds) == 1
    assert len(session.read_idb_store("tracks")) == 1
    assert len(session.read_idb_store("polygons")) == 1


@test_case(
    area=AREA,
    tier=1,
    items=(31,),
    description="Settings offer no unusable Google Drive field and WebDAV PUT/GET roundtrip works.",
)
def test_t1_a8_webdav_roundtrip_without_unusable_gdrive_field(session: TestSession) -> None:
    page = session.open_app()
    _create_find(page, "Cloudový vltavín", "14.0")

    locators.nav_button(page, "Zápisník").click()
    cloud_dlg = _open_cloud_or_settings(page, r"Cloud|Google\s*Disk|WebDAV|Synchroniz")
    dlg_text = cloud_dlg.inner_text()
    assert not re.search(r"Client\s*ID|OAuth", dlg_text, re.I), f"Google Drive Client ID nic nedělal a nemá v nastavení být: {dlg_text}"

    url_input = cloud_dlg.get_by_label(re.compile(r"WebDAV.*URL|Adresa.*WebDAV|WebDAV", re.I))
    if url_input.count() == 0:
        url_input = cloud_dlg.get_by_placeholder(re.compile(r"webdav|https://", re.I))
    expect(url_input.first).to_be_visible()
    url_input.first.fill("https://webdav.example.test/lovec/backup.zip")

    upload_btn = cloud_dlg.get_by_role("button", name=re.compile(r"Nahrát.*WebDAV|Odeslat.*WebDAV|Zálohovat.*WebDAV|Nahrát", re.I)).first
    expect(upload_btn).to_be_visible()
    upload_btn.click()

    deadline = 0
    while session.router.count_urls_matching("webdav.example.test") == 0 and deadline < 30:
        page.wait_for_timeout(100)
        deadline += 1

    assert session.router.count_urls_matching("webdav.example.test") >= 1
    assert len(session.router.webdav_store) >= 1, "Expected backup bytes uploaded into WebDAV store"

    with session.new_session() as s2:
        s2.router.webdav_store = session.router.webdav_store
        p2 = s2.open_app()
        locators.nav_button(p2, "Zápisník").click()
        dlg2 = _open_cloud_or_settings(p2, r"Cloud|Google\s*Disk|WebDAV|Synchroniz")
        url2 = dlg2.get_by_label(re.compile(r"WebDAV.*URL|Adresa.*WebDAV|WebDAV", re.I))
        if url2.count() == 0:
            url2 = dlg2.get_by_placeholder(re.compile(r"webdav|https://", re.I))
        url2.first.fill("https://webdav.example.test/lovec/backup.zip")
        dl_btn = dlg2.get_by_role("button", name=re.compile(r"Stáhnout.*WebDAV|Obnovit.*WebDAV|Stáhnout", re.I)).first
        dl_btn.click()

        p2.wait_for_function(
            """() => Boolean(
                document.querySelector('#import-options-modal.open') ||
                (localStorage.getItem('vltavinLovecFinds') || '').includes('Cloudový vltavín') ||
                (document.querySelector('#logbook-list')?.innerText || '').includes('Cloudový vltavín')
            )"""
        )
        imp_modal = locators.import_options_modal(p2)
        if imp_modal.count() > 0 and imp_modal.is_visible():
            imp_modal.get_by_role("button", name=re.compile(r"Nahradit|Sloučit", re.I)).first.click()
            p2.wait_for_timeout(150)
            confirm = locators.app_dialog_modal(p2)
            if confirm.count() > 0 and confirm.is_visible():
                confirm.get_by_role("button", name=re.compile(r"Potvrdit|Nahradit|Ano", re.I)).first.click()
            expect(imp_modal).to_be_hidden()

        if locators.open_dialog(p2).count() > 0 and locators.open_dialog(p2).first.is_visible():
            p2.keyboard.press("Escape")

        locators.nav_button(p2, "Zápisník").click()
        expect(p2.locator("#logbook-list")).to_contain_text("Cloudový vltavín")
        s2.assert_clean()


@test_case(
    area=AREA,
    tier=1,
    items=(32,),
    description="App PIN lock hashes PIN without plaintext storage, locks on reload, rejects wrong PIN, and unlocks on valid PIN.",
)
def test_t1_a8_app_lock_pin_setup_reload_wrong_pin_and_unlock(session: TestSession) -> None:
    page = session.open_app()
    _create_find(page, "Chráněný vltavín", "13.2")

    dlg = _open_cloud_or_settings(page, r"Zámek|PIN|Zabezpečení|Nastavení")
    pin_inputs = locators.pin_setup_inputs(dlg)
    expect(pin_inputs.first).to_be_visible()
    pin_inputs.nth(0).fill("2580")
    if pin_inputs.count() >= 2:
        pin_inputs.nth(1).fill("2580")

    save_pin_btn = dlg.get_by_role("button", name=re.compile(r"Nastavit PIN|Zapnout zámek|Uložit PIN|Aktivovat", re.I)).first
    expect(save_pin_btn).to_be_visible()
    save_pin_btn.click()

    page.wait_for_function(
        """() => {
            const hasLockLS = Object.keys(localStorage).some(k => {
                const v = localStorage.getItem(k) || '';
                return (k.includes('Settings') || /lock|pin/i.test(k)) && /salt|hash|pinConfig|pinHash|pinSalt|digest|pbkdf2|verifier/i.test(v);
            });
            const toast = document.querySelector('#toast.show');
            const openDlg = document.querySelector('.custom-modal.open');
            const hasDisableBtn = openDlg && /Odebrat PIN|Vypnout zámek|Odstranit PIN|Zrušit PIN/i.test(openDlg.innerText || '');
            return hasLockLS || Boolean(toast && /PIN|zámek|uložen|aktiv/i.test(toast.innerText || '')) || Boolean(hasDisableBtn);
        }"""
    )

    raw_ls = json.dumps(session.read_local_storage(parse_json=False))
    assert "2580" not in raw_ls, "Plaintext PIN must never be stored in localStorage"

    page.reload(wait_until="networkidle")
    lock = locators.app_lock_screen(page)
    expect(lock).to_be_visible()

    lock_input = lock.locator("input").first
    expect(lock_input).to_be_visible()
    lock_input.fill("0000")
    unlock_btn = lock.get_by_role("button", name=re.compile(r"Odemknout|Potvrdit|Vstoupit", re.I)).first
    unlock_btn.click()

    expect(lock).to_be_visible()
    expect(lock).to_contain_text(re.compile(r"Nesprávn|Chybn|Neplatn", re.I))

    lock_input.fill("2580")
    unlock_btn.click()
    expect(lock).to_be_hidden()

    expect(page.locator("#total-finds-home")).to_have_text("1")

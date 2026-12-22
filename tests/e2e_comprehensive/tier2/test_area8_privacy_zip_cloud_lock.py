"""Tier 2 — Area A8: Private Mode, ZIP Archive, WebDAV & App Lock Edge/Error Tests (5 tests)."""

from __future__ import annotations

import io
import json
import re
import zipfile

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A8"


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


def _create_find(page: Page, name: str, weight: str) -> None:
    if not page.locator("#page-map.active").is_visible():
        locators.nav_button(page, "Mapa").click()
        expect(page.locator("#map.leaflet-container")).to_be_visible()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill(name)
    dlg.locator("#find-weight").fill(weight)
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()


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
    tier=2,
    items=(32,),
    description="WebAuthn platform biometric authenticator enrolls on http://localhost and unlocks #app-lock-screen after reload.",
)
def test_t2_a8_webauthn_biometric_enroll_and_unlock_localhost(session: TestSession) -> None:
    page = _open_app_clean(session)
    assert page.url.startswith("http://localhost:")
    session.enable_virtual_webauthn()

    _create_find(page, "Biometrický vltavín", "15.1")

    dlg = _open_cloud_or_settings(page, r"Zámek|PIN|Zabezpečení|Nastavení")
    pin_inputs = locators.pin_setup_inputs(dlg)
    expect(pin_inputs.first).to_be_visible()
    pin_inputs.nth(0).fill("4321")
    if pin_inputs.count() >= 2:
        pin_inputs.nth(1).fill("4321")
    dlg.get_by_role("button", name=re.compile(r"Nastavit PIN|Zapnout zámek|Uložit PIN|Aktivovat", re.I)).first.click()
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

    bio_enroll_btn = dlg.get_by_role("button", name=re.compile(r"Biometri|Otisk|FaceID|TouchID|WebAuthn", re.I)).first
    expect(bio_enroll_btn).to_be_visible()
    bio_enroll_btn.click()
    page.wait_for_function(
        """() => {
            const hasBioLS = Object.keys(localStorage).some(k => {
                const v = localStorage.getItem(k) || '';
                return (k.includes('Settings') || /lock|bio|webauthn/i.test(k)) && /credential|webauthn|biometric|credId/i.test(v);
            });
            const toast = document.querySelector('#toast.show');
            const openDlg = document.querySelector('.custom-modal.open');
            const hasBioBtn = openDlg && /Vypnout biometri|Odebrat biometri|Biometrie aktivní/i.test(openDlg.innerText || '');
            return hasBioLS || Boolean(toast && /Biometri|otisk|uložen|aktiv/i.test(toast.innerText || '')) || Boolean(hasBioBtn);
        }"""
    )

    raw_ls = json.dumps(session.read_local_storage(parse_json=False))
    assert "4321" not in raw_ls

    page.reload(wait_until="networkidle")
    lock = locators.app_lock_screen(page)
    expect(lock).to_be_visible()

    bio_unlock_btn = lock.get_by_role("button", name=re.compile(r"Biometri|Otisk|FaceID|TouchID|WebAuthn", re.I)).first
    expect(bio_unlock_btn).to_be_visible()
    bio_unlock_btn.click()

    expect(lock).to_be_hidden()
    expect(page.locator("#total-finds-home")).to_have_text("1")


@test_case(
    area=AREA,
    tier=2,
    items=(29, 32),
    description="Corrupt/incomplete ZIP imports fail cleanly without data wipe; repeated wrong PIN triggers brute-force backoff.",
)
def test_t2_a8_corrupt_zip_and_wrong_pin_brute_force_backoff(session: TestSession) -> None:
    page = _open_app_clean(session)
    _create_find(page, "Chráněná sbírka", "10.0")

    # 1. Corrupt ZIP payloads (truncated bytes + ZIP missing data.json)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("readme.txt", b"No data.json here")
    nodata_zip = buf.getvalue()

    locators.nav_button(page, "Zápisník").click()
    for fname, raw in (("broken.zip", b"PK\x03\x04truncated_corrupt_bytes"), ("nodata.zip", nodata_zip)):
        page.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file(fname, raw, "application/zip")]
        )
        page.wait_for_timeout(200)
        err_dlg = locators.app_dialog_modal(page)
        if err_dlg.count() > 0 and err_dlg.is_visible():
            err_dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
            expect(err_dlg).to_be_hidden()
        else:
            expect(locators.toast_shown(page)).to_be_visible()
        assert session.native_dialogs == []
        finds = session.read_local_storage("vltavinLovecFinds")
        assert isinstance(finds, list) and len(finds) == 1

    # 2. Wrong PIN brute-force backoff persists across reload
    dlg = _open_cloud_or_settings(page, r"Zámek|PIN|Zabezpečení|Nastavení")
    pin_inputs = locators.pin_setup_inputs(dlg)
    expect(pin_inputs.first).to_be_visible()
    pin_inputs.nth(0).fill("1357")
    if pin_inputs.count() >= 2:
        pin_inputs.nth(1).fill("1357")
    dlg.get_by_role("button", name=re.compile(r"Nastavit PIN|Zapnout zámek|Uložit PIN|Aktivovat", re.I)).first.click()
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

    page.reload(wait_until="networkidle")
    lock = locators.app_lock_screen(page)
    expect(lock).to_be_visible()

    lock_input = lock.locator("input").first
    unlock_btn = lock.get_by_role("button", name=re.compile(r"Odemknout|Potvrdit|Vstoupit", re.I)).first

    for attempt in range(5):
        if lock_input.is_disabled() or unlock_btn.is_disabled():
            break
        lock_input.fill(f"900{attempt}")
        unlock_btn.click()
        page.wait_for_timeout(120)

    lock_txt = lock.inner_text()
    is_locked_out = (
        unlock_btn.is_disabled()
        or lock_input.is_disabled()
        or bool(re.search(r"počkejte|zablok|uzamč|sekund|chvíli|příliš", lock_txt, re.I))
    )
    assert is_locked_out, f"Expected brute-force backoff after repeated wrong PINs, lock text: {lock_txt!r}"

    # Verify cooldown cannot be bypassed by immediate page reload or submitting correct PIN while locked out
    page.reload(wait_until="networkidle")
    expect(lock).to_be_visible()
    if not lock_input.is_disabled() and not unlock_btn.is_disabled():
        lock_input.fill("1357")
        unlock_btn.click()
        expect(lock).to_be_visible()


@test_case(
    area=AREA,
    tier=2,
    items=(28,),
    description="Private/Panic mode stays enforced across all navigation tabs, map layers (heatmap/polygons), and page reload.",
)
def test_t2_a8_private_mode_persists_or_protects_across_navigation(session: TestSession) -> None:
    page = _open_app_clean(session)
    locators.nav_button(page, "Zápisník").click()
    v4_bytes = json.dumps(sample_data.build_v4_backup_obj(), ensure_ascii=False).encode("utf-8")
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("priv_v4.json", v4_bytes, "application/json")]
    )
    imp_modal = locators.import_options_modal(page)
    expect(imp_modal).to_be_visible()
    imp_modal.get_by_role("button", name=re.compile(r"Nahradit vše", re.I)).first.click()
    page.wait_for_timeout(150)
    confirm = locators.app_dialog_modal(page)
    if confirm.count() > 0 and confirm.is_visible():
        confirm.get_by_role("button", name=re.compile(r"Potvrdit|Nahradit|Ano", re.I)).first.click()
    expect(imp_modal).to_be_hidden()

    # Enable heatmap on map before activating Private Mode
    locators.nav_button(page, "Mapa").click()
    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("checkbox", name=re.compile(r"Heatmap|Hustota", re.I)).check()
    close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
    if close_btn.count() > 0:
        close_btn.first.click()
    else:
        page.keyboard.press("Escape")

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)

    # Reload must keep Private Mode active (never accidentally leak personal data on F5)
    page.reload(wait_until="networkidle")
    session.dismiss_startup_if_open()

    assert page.locator("#total-finds-home").inner_text().strip() != "1"
    assert "16.8" not in page.locator("#total-weight-home").inner_text()

    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).not_to_contain_text("Importovaný v4 kus")
    page.locator("#subtab-tracks").click()
    expect(page.locator("#tracks-list")).not_to_contain_text("Výprava Chlum – Import")
    page.locator("#subtab-stats").click()
    expect(page.locator("#stats-container")).not_to_contain_text("Importovaný v4 kus")

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("vezovata")
    expect(page.locator("#sites-list-container")).not_to_contain_text("Soukromé pole Věžovatá")

    # Map heatmap must also hide user find points in Private Mode
    locators.nav_button(page, "Mapa").click()
    page.wait_for_timeout(250)
    heatmap_nonzero = page.evaluate(
        """() => {
            const canvases = [...document.querySelectorAll('#map canvas.heatmap-canvas, #map .leaflet-heatmap-pane canvas, #map canvas')];
            return canvases.some(c => {
                const st = getComputedStyle(c);
                if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
                const ctx = c.getContext('2d');
                if (!ctx || c.width === 0 || c.height === 0) return false;
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
                return false;
            });
        }"""
    )
    assert heatmap_nonzero is False, "Private Mode must mask personal find heatmap on Map"

    # Toggle Private Mode back off -> all personal data restored
    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    expect(page.locator("#total-finds-home")).to_have_text("1")
    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).to_contain_text("Importovaný v4 kus")


@test_case(
    area=AREA,
    tier=2,
    items=(29, 30),
    description="Importing a .zip archive containing multiple photos restores every photo Blob into IndexedDB and Lightbox.",
)
def test_t2_a8_zip_import_with_photos_restores_idb_blobs(session: TestSession) -> None:
    page = _open_app_clean(session)
    v4_obj = sample_data.build_v4_backup_obj(find_id=1720000001000, track_id=1720000002000, polygon_id=1720000003000)
    zip_bytes = sample_data.build_test_zip(
        v4_obj,
        photos={
            "1720000001000_p1.jpg": sample_data.EMERALD_JPG,
            "1720000001000_p2.jpg": sample_data.AMBER_JPG,
        },
    )

    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("multi_photo_backup.zip", zip_bytes, "application/zip")]
    )
    imp_modal = locators.import_options_modal(page)
    expect(imp_modal).to_be_visible()
    imp_modal.get_by_role("button", name=re.compile(r"Nahradit vše|Sloučit", re.I)).first.click()
    page.wait_for_timeout(150)
    confirm = locators.app_dialog_modal(page)
    if confirm.count() > 0 and confirm.is_visible():
        confirm.get_by_role("button", name=re.compile(r"Potvrdit|Nahradit|Ano", re.I)).first.click()
    expect(imp_modal).to_be_hidden()

    expect(page.locator("#logbook-list")).to_contain_text("Importovaný v4 kus")
    page.wait_for_function(
        "() => { const i = document.querySelector('#logbook-list img[data-photo-id]'); "
        "return i && !i.classList.contains('hidden') && i.naturalWidth > 0; }"
    )

    photos_idb = session.read_idb_store("photos")
    assert len(photos_idb) == 2, f"Expected 2 photo blobs restored in IDB, got {photos_idb}"
    ids = {str(p.get("id")) for p in photos_idb}
    assert ids == {"1720000001000_p1", "1720000001000_p2"}
    for rec in photos_idb:
        assert rec["blobInfo"]["magicHex"].startswith("ffd8ff")
        assert rec["blobInfo"]["size"] > 0

    assert len(session.read_idb_store("tracks")) == 1
    assert len(session.read_idb_store("polygons")) == 1

    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()
    expect(lb).to_contain_text("2")


@test_case(
    area=AREA,
    tier=2,
    items=(31,),
    description="WebDAV HTTP 401 unauthorized upload & download fail gracefully with Czech error notice and preserve local data.",
)
def test_t2_a8_webdav_server_401_error_handling(session: TestSession) -> None:
    session.ignore_console_error("status of 401")
    session.router.webdav_status_override = 401

    page = _open_app_clean(session)
    _create_find(page, "WebDAV chráněný kus", "9.9")

    locators.nav_button(page, "Zápisník").click()
    cloud_dlg = _open_cloud_or_settings(page, r"Cloud|Google\s*Disk|WebDAV|Synchroniz")

    url_input = cloud_dlg.get_by_label(re.compile(r"WebDAV.*URL|Adresa.*WebDAV|WebDAV", re.I))
    if url_input.count() == 0:
        url_input = cloud_dlg.get_by_placeholder(re.compile(r"webdav|https://", re.I))
    expect(url_input.first).to_be_visible()
    url_input.first.fill("https://webdav.example.test/lovec/backup.zip")

    pre_modal_txt = cloud_dlg.inner_text()
    upload_btn = cloud_dlg.get_by_role("button", name=re.compile(r"Nahrát.*WebDAV|Odeslat.*WebDAV|Zálohovat.*WebDAV|Nahrát", re.I)).first
    upload_btn.click()

    page.wait_for_function(
        """(preTxt) => {
            const errRe = /401|neoprávněn|odmítn|chyba|selhal|nesprávn|nezdař/i;
            const appDlg = document.querySelector('#app-dialog-modal.open');
            if (appDlg && errRe.test(appDlg.innerText || '')) return true;
            const toast = document.querySelector('#toast.show');
            if (toast && errRe.test(toast.innerText || '')) return true;
            const openModal = document.querySelector('.custom-modal.open');
            if (openModal) {
                const curTxt = openModal.innerText || '';
                if (curTxt !== preTxt) {
                    const alerts = [...openModal.querySelectorAll('[role="alert"], [aria-live], .error, .text-red-600, .text-red-500, .text-red-400, p, div, span')];
                    for (const el of alerts) {
                        if (el.closest('label, button, h1, h2, h3')) continue;
                        const t = (el.innerText || '').trim();
                        if (t && errRe.test(t) && !preTxt.includes(t)) return true;
                    }
                }
            }
            return false;
        }""",
        arg=pre_modal_txt,
    )
    assert session.native_dialogs == []
    assert session.router.count_urls_matching("webdav.example.test") >= 1
    assert session.router.webdav_store == {}

    err_dlg = locators.app_dialog_modal(page)
    if err_dlg.count() > 0 and err_dlg.is_visible():
        err_dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
        expect(err_dlg).to_be_hidden()

    # Verify local find was not corrupted and subsequent upload succeeds once 401 is cleared
    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds) == 1

    session.router.webdav_status_override = None
    if not cloud_dlg.is_visible():
        cloud_dlg = _open_cloud_or_settings(page, r"Cloud|Google\s*Disk|WebDAV|Synchroniz")
        url_input = cloud_dlg.get_by_label(re.compile(r"WebDAV.*URL|Adresa.*WebDAV|WebDAV", re.I))
        if url_input.count() == 0:
            url_input = cloud_dlg.get_by_placeholder(re.compile(r"webdav|https://", re.I))
        url_input.first.fill("https://webdav.example.test/lovec/backup.zip")
    cloud_dlg.get_by_role("button", name=re.compile(r"Nahrát.*WebDAV|Odeslat.*WebDAV|Zálohovat.*WebDAV|Nahrát", re.I)).first.click()

    deadline = 0
    while len(session.router.webdav_store) == 0 and deadline < 30:
        page.wait_for_timeout(100)
        deadline += 1
    assert len(session.router.webdav_store) >= 1

"""Tier 3 — Pairwise E2E Tests Touching Area A8 (A8+A9, 1 test)."""

from __future__ import annotations

import json
import re

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case


def _create_find(page: Page, name: str, weight: str) -> None:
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


def _wait_for_pin_configured(page: Page) -> None:
    page.wait_for_function(
        """() => {
            const toastTxt = document.querySelector('#toast.show')?.innerText || '';
            if (/PIN.*(nastaven|uložen|zapnut|aktiv)|zámek.*(zapnut|aktiv)/i.test(toastTxt)) return true;
            try {
                const raw = localStorage.getItem('vltavinAppSettings_v1');
                if (raw) {
                    const parsed = JSON.parse(raw);
                    const pc = parsed && parsed.pinConfig;
                    if (pc && (pc.hash || pc.salt || Object.keys(pc).length > 0)) return true;
                    if (parsed && (parsed.pinHash || parsed.lockEnabled || parsed.lock?.pinHash)) return true;
                }
            } catch {}
            for (const key of Object.keys(localStorage)) {
                if (/lock|pin/i.test(key) && localStorage.getItem(key)) return true;
            }
            const dlg = document.querySelector('.custom-modal.open');
            if (dlg && /Vypnout\\s*(PIN|zámek)|Odebrat\\s*PIN|Zrušit\\s*PIN|Zámek\\s*(aktivní|zapnut)/i.test(dlg.innerText || '')) {
                return true;
            }
            return false;
        }"""
    )


@test_case(
    area="A8+A9",
    tier=3,
    items=(28, 29, 32, 33, 34, 43),
    description="App lock (PIN + WebAuthn) & Private Mode integrate with Sunlight theme, custom corrupt-import dialogs, and 5s Undo.",
)
def test_t3_a8_a9_app_lock_webauthn_custom_dialogs_corrupt_zip_and_sunlight_privacy(session: TestSession) -> None:
    session.enable_virtual_webauthn()
    page = session.open_app()
    _create_find(page, "Chráněný kus A8A9", "14.1")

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

    _toggle_private_mode(page)

    settings_btn = page.get_by_role("button", name=re.compile(r"Zámek|PIN|Zabezpečení|Nastavení", re.I)).first
    expect(settings_btn).to_be_visible()
    settings_btn.click()
    sdlg = locators.open_dialog(page)
    expect(sdlg).to_be_visible()

    pin_inputs = locators.pin_setup_inputs(sdlg)
    expect(pin_inputs.first).to_be_visible()
    pin_inputs.nth(0).fill("2580")
    if pin_inputs.count() >= 2:
        pin_inputs.nth(1).fill("2580")
    sdlg.get_by_role("button", name=re.compile(r"Nastavit PIN|Zapnout zámek|Uložit PIN|Aktivovat", re.I)).first.click()
    _wait_for_pin_configured(page)
    assert "2580" not in json.dumps(session.read_local_storage(parse_json=False))

    bio_btn = sdlg.get_by_role("button", name=re.compile(r"Biometri|otisk|WebAuthn|Touch\s*ID|Face\s*ID", re.I))
    if bio_btn.count() > 0:
        bio_btn.first.click()
        page.wait_for_timeout(350)
    page.keyboard.press("Escape")
    expect(sdlg).to_be_hidden()

    page.reload(wait_until="networkidle")
    lock = locators.app_lock_screen(page)
    expect(lock).to_be_visible()
    assert page.evaluate(
        "() => document.documentElement.classList.contains('sunlight') || document.documentElement.dataset.theme === 'sunlight'"
    ) is True

    # Try wrong PIN first
    lock.locator("input").first.fill("0000")
    lock.get_by_role("button", name=re.compile(r"Odemknout|Potvrdit|Vstoupit", re.I)).first.click()
    expect(lock).to_be_visible()

    # Unlock via biometric if active or valid PIN
    bio_unlock = lock.get_by_role("button", name=re.compile(r"Biometri|otisk|WebAuthn", re.I))
    if bio_unlock.count() > 0 and bio_unlock.first.is_visible():
        bio_unlock.first.click()
    else:
        lock.locator("input").first.fill("2580")
        lock.get_by_role("button", name=re.compile(r"Odemknout|Potvrdit|Vstoupit", re.I)).first.click()
    expect(lock).to_be_hidden()

    # Corrupt JSON / ZIP imports use custom #app-dialog-modal (never native alert) without wiping data
    locators.nav_button(page, "Zápisník").click()
    for fname, payload, mime in (
        ("corrupt.zip", b"not-a-zip-archive", "application/zip"),
        ("empty.json", sample_data.EMPTY_ARRAY_JSON.encode("utf-8"), "application/json"),
    ):
        page.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file(fname, payload, mime)]
        )
        err_dlg = locators.app_dialog_modal(page)
        expect(err_dlg).to_be_visible()
        assert session.native_dialogs == []
        err_dlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
        expect(err_dlg).to_be_hidden()

    # Turn off Private Mode, delete find via custom dialog, and restore via 5s Undo
    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).to_contain_text("Chráněný kus A8A9")

    page.locator("[data-find-action='delete']").first.click()
    cdlg = locators.app_dialog_modal(page)
    expect(cdlg).to_be_visible()
    cdlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(cdlg).to_be_hidden()

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    toast.get_by_role("button", name=re.compile(r"Zpět", re.I)).click()
    expect(page.locator("#logbook-list")).to_contain_text("Chráněný kus A8A9")

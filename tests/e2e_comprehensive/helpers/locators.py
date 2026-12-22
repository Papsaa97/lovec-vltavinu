"""Opaque-box Playwright locators prioritizing accessible roles + Czech UI text and PROJECT.md contract IDs."""

from __future__ import annotations

import re
from playwright.sync_api import Locator, Page


def nav_bar(page: Page) -> Locator:
    return page.get_by_role("navigation", name="Hlavní navigace")


def nav_button(page: Page, tab_label: str) -> Locator:
    """Locate a bottom navigation tab button by Czech label ('Domů', 'Mapa', 'Databáze', 'Zápisník')."""
    return nav_bar(page).get_by_role("button", name=re.compile(rf"^{re.escape(tab_label)}$", re.I))


def open_dialog(page: Page, name_pattern: str | re.Pattern[str] | None = None) -> Locator:
    """Locate visible open modal dialog (filtering display:none closed .custom-modal nodes)."""
    if name_pattern is not None:
        pat = re.compile(name_pattern, re.I) if isinstance(name_pattern, str) else name_pattern
        return page.get_by_role("dialog", name=pat)
    return page.get_by_role("dialog")


def toast_shown(page: Page) -> Locator:
    """Locate #toast only when actively shown (.show class; bare #toast uses opacity:0)."""
    return page.locator("#toast.show")


def layer_sheet_button(page: Page) -> Locator:
    return page.locator("#btn-layers")


def layer_sheet_modal(page: Page) -> Locator:
    return page.locator("#layer-sheet-modal.open")


def _open_map_tools(page: Page) -> None:
    if page.locator("#map-tools-modal.open").count() == 0:
        page.locator("#btn-map-tools").click()


def offline_tiles_button(page: Page) -> Locator:
    """Tlačítko žije v nabídce Nástroje mapy, takže ji nejdřív otevře."""
    _open_map_tools(page)
    return page.locator("#btn-offline-tiles")


def polygon_draw_button(page: Page) -> Locator:
    """Tlačítko žije v nabídce Nástroje mapy, takže ji nejdřív otevře."""
    _open_map_tools(page)
    return page.locator("#btn-polygon-draw")


def offline_modal(page: Page) -> Locator:
    return page.locator("#offline-modal.open")


def track_button(page: Page) -> Locator:
    return page.locator("#btn-track")


def track_hud(page: Page) -> Locator:
    return page.locator("#track-hud:not(.hidden)")


def track_recovery_modal(page: Page) -> Locator:
    return page.locator("#track-recovery-modal.open")


def quick_pin_button(page: Page) -> Locator:
    return page.locator("#btn-quick-pin")


def add_find_button(page: Page) -> Locator:
    return page.locator("#btn-add-find")


def add_find_modal(page: Page) -> Locator:
    return page.locator("#add-modal.open")


def find_track_select(page: Page) -> Locator:
    return page.locator("#find-track-id")


def radar_panel(page: Page) -> Locator:
    return page.locator("#radar-panel")


def site_modal(page: Page) -> Locator:
    return page.locator("#site-modal.open")


def site_form_modal(page: Page) -> Locator:
    return page.locator("#site-form-modal.open")


def import_options_modal(page: Page) -> Locator:
    return page.locator("#import-options-modal.open")


def app_dialog_modal(page: Page) -> Locator:
    return page.locator("#app-dialog-modal.open")


def app_lock_screen(page: Page) -> Locator:
    return page.locator("#app-lock-screen")


def sw_update_banner(page: Page) -> Locator:
    return page.locator("#sw-update-banner")


def theme_toggle_button(page: Page) -> Locator:
    return page.locator("#theme-toggle-btn")


def private_mode_button(page: Page) -> Locator:
    return page.get_by_role("button", name=re.compile(r"Soukromý režim", re.I))


def logbook_subtab(page: Page, label: str) -> Locator:
    return page.locator("#page-logbook [role='tablist']").get_by_role(
        "tab", name=re.compile(rf"^{re.escape(label)}$", re.I)
    )


def lightbox_modal(page: Page) -> Locator:
    return page.locator("#lightbox-modal.open")


def startup_modal(page: Page) -> Locator:
    return page.locator("#startup-modal.open")


def backup_prompt_modal(page: Page) -> Locator:
    return page.locator("#backup-prompt-modal.open")


def unsaved_badge(page: Page) -> Locator:
    return page.get_by_text(re.compile(r"Nezálohováno\s+\d+\s+změn", re.I))


def offline_plan_count(root: Page | Locator) -> Locator:
    return root.locator("#offline-plan-count")


def offline_plan_size(root: Page | Locator) -> Locator:
    return root.locator("#offline-plan-size")


def offline_plan_estimate_text(modal: Locator) -> str:
    """Safely extract the planned download MB/KB estimate text from #offline-modal without matching cached totals."""
    size_el = modal.locator("#offline-plan-size")
    if size_el.count() > 0:
        txt = size_el.first.inner_text().strip()
        if re.search(r"\d+(?:[.,]\d+)?\s*(?:MB|KB|kB|B)\b", txt, re.I):
            return txt

    count_el = modal.locator("#offline-plan-count")
    if count_el.count() > 0:
        txt = count_el.first.inner_text().strip()
        if re.search(r"\d+(?:[.,]\d+)?\s*(?:MB|KB|kB|B)\b", txt, re.I):
            return txt

    for line in modal.inner_text().splitlines():
        clean = line.strip()
        if not clean:
            continue
        if re.search(r"uloženo|celkem|cache", clean, re.I):
            continue
        if re.search(r"(?:odhad|velikost|výřez|plán)", clean, re.I) and re.search(
            r"\d+(?:[.,]\d+)?\s*(?:MB|KB|kB|B)\b", clean, re.I
        ):
            return clean

    for line in modal.inner_text().splitlines():
        clean = line.strip()
        if clean and not re.search(r"uloženo|celkem|cache", clean, re.I):
            if re.search(r"\d+(?:[.,]\d+)?\s*(?:MB|KB|kB|B)\b", clean, re.I):
                return clean

    return modal.inner_text().strip()


def expand_settings(container: Locator) -> None:
    """Zámek a WebDAV jsou v Nastavení sbalené; rozbalí je stejně jako uživatel, klepnutím na nadpis."""
    closed = container.locator("details:not([open]) > summary.settings-summary")
    while closed.count() > 0:
        closed.first.click()


def pin_setup_inputs(container: Locator) -> Locator:
    """Locate PIN setup/confirmation inputs inside a dialog while scoping away from WebDAV password fields."""
    expand_settings(container)
    explicit_pin = container.locator(
        "input[id*='pin' i]:not([disabled]), "
        "input[name*='pin' i]:not([disabled]), "
        "input[placeholder*='PIN' i]:not([disabled]), "
        "input[aria-label*='PIN' i]:not([disabled]), "
        "input[data-pin-input]:not([disabled])"
    )
    if explicit_pin.count() > 0:
        return explicit_pin

    lock_section = container.locator("[id*='lock' i], [data-section*='lock' i], [data-lock]")
    if lock_section.count() > 0:
        section_inputs = lock_section.locator(
            "input[type='password']:not([disabled]), input[inputmode='numeric']:not([disabled])"
        )
        if section_inputs.count() > 0:
            return section_inputs

    labeled = container.get_by_label(re.compile(r"\bPIN\b", re.I)).locator("xpath=self::input[not(@disabled)]")
    if labeled.count() > 0:
        return labeled

    return container.locator(
        "input[type='password']:not([disabled]):not([id*='webdav' i]):not([name*='webdav' i])"
        ":not([id*='dav' i]):not([name*='dav' i]):not([placeholder*='heslo' i]):not([aria-label*='heslo' i]), "
        "input[inputmode='numeric']:not([disabled]):not([id*='webdav' i]):not([name*='webdav' i])"
        ":not([id*='dav' i]):not([name*='dav' i])"
    )


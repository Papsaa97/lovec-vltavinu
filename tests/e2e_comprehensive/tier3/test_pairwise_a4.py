"""Tier 3 — Pairwise E2E Tests Touching Area A4 (A4+A5 through A4+A9, 5 tests)."""

from __future__ import annotations

import json
import re
from datetime import datetime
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


def _relative_luminance(rgb_str: str) -> float:
    m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)", rgb_str)
    assert m is not None, f"Unexpected CSS color string: {rgb_str!r}"

    def _chan(val: int) -> float:
        s = val / 255.0
        return s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4

    r, g, b = _chan(int(m.group(1))), _chan(int(m.group(2))), _chan(int(m.group(3)))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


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
    area="A4+A5",
    tier=3,
    items=(16, 18, 19, 20, 21),
    description="Site weather 'Ideální po dešti' workflow leads to logging a tagged multi-photo find, PNG catalog card (no GPS), and BOM CSV.",
)
def test_t3_a4_a5_after_rain_find_logged_with_gallery_dimensions_card_and_csv(session: TestSession) -> None:
    session.router.weather_mode = "ideal_after_rain"
    page = session.open_app()

    modal = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    expect(modal.locator("#site-weather-box")).to_contain_text(re.compile(r"14[.,]4\s*mm"))
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Po dešti Chlum 14mm")
    dlg.locator("#find-weight").fill("17.8")
    dlg.locator("#find-note").fill("Nalezeno po dešti 14.4 mm a slunci")
    dlg.get_by_label(re.compile(r"Délka", re.I)).first.fill("35.0")
    dlg.get_by_label(re.compile(r"Šířka", re.I)).first.fill("22.0")
    dlg.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill("11.5")
    tags = dlg.get_by_label(re.compile(r"Štítky|Tagy", re.I))
    if tags.count() == 0:
        tags = dlg.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek", re.I))
    tags.first.fill("Po dešti, Muzejní")

    files = [
        sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
        sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
    ]
    _upload_photos(dlg, files)

    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    locators.nav_button(page, "Zápisník").click()
    card_btn = page.locator("#logbook-list").get_by_role(
        "button", name=re.compile(r"Katalogová karta|Sbírková karta|Karta", re.I)
    ).first
    expect(card_btn).to_be_visible()
    with page.expect_download() as dl_png:
        card_btn.click()
        page.wait_for_timeout(200)
        cdlg = locators.open_dialog(page)
        if cdlg.count() > 0 and cdlg.is_visible():
            cdlg.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()
    png_bytes = Path(dl_png.value.path()).read_bytes()
    card_info_1 = session.verify_catalog_png(
        png_bytes,
        forbidden_substrings=("48.818", "14.562", "lat", "lng", "GPS"),
    )

    csv_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"CSV|Excel", re.I)).first
    with page.expect_download() as dl_csv:
        csv_btn.click()
        page.wait_for_timeout(200)
        cdlg = locators.open_dialog(page)
        if cdlg.count() > 0 and cdlg.is_visible():
            cdlg.get_by_role("button", name=re.compile(r"Stáhnout|Export", re.I)).first.click()
    csv_bytes = Path(dl_csv.value.path()).read_bytes()
    rows = session.verify_csv_bytes(csv_bytes, expected_delimiter=";", expect_bom=True, min_rows=2)
    flat = ";".join(rows[1])
    assert "Po dešti Chlum 14mm" in flat and "Muzejní" in flat

    # Coordinate-invariance check across two different GPS coordinates in the same Chlum region
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    session.set_gps_default(48.8192, 14.5634, 5.0)
    page.locator("#btn-locate").click()
    page.wait_for_function("() => document.querySelector('#btn-locate')?.classList.contains('gps-active')")
    session.emit_gps(48.8192, 14.5634, 5.0)

    locators.add_find_button(page).click()
    dlg2 = locators.add_find_modal(page)
    expect(dlg2).to_be_visible()
    dlg2.locator("#btn-loc-gps").click()
    expect(dlg2.locator("#location-status")).to_contain_text("48.8192")
    dlg2.locator("#find-name").fill("Po dešti Chlum 14mm")
    dlg2.locator("#find-weight").fill("17.8")
    dlg2.locator("#find-note").fill("Nalezeno po dešti 14.4 mm a slunci")
    dlg2.get_by_label(re.compile(r"Délka", re.I)).first.fill("35.0")
    dlg2.get_by_label(re.compile(r"Šířka", re.I)).first.fill("22.0")
    dlg2.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill("11.5")
    tags2 = dlg2.get_by_label(re.compile(r"Štítky|Tagy", re.I))
    if tags2.count() == 0:
        tags2 = dlg2.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek", re.I))
    tags2.first.fill("Po dešti, Muzejní")
    _upload_photos(dlg2, files)
    dlg2.locator("#btn-save-find").click()
    expect(dlg2).to_be_hidden()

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
        cdlg2 = locators.open_dialog(page)
        if cdlg2.count() > 0 and cdlg2.is_visible():
            cdlg2.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()
    png_bytes_2 = Path(dl_png_2.value.path()).read_bytes()
    card_info_2 = session.verify_catalog_png(
        png_bytes_2,
        forbidden_substrings=("48.819", "14.563", "48.818", "14.562", "lat", "lng", "GPS"),
    )
    assert card_info_1["rgb_sha256"] == card_info_2["rgb_sha256"], (
        "Catalog PNG pixels must remain coordinate-invariant across different GPS coords in the same region"
    )


@test_case(
    area="A4+A6",
    tier=3,
    items=(15, 22),
    description="5-region Po dešti rainfall ranking on Home aligns with top-site leaderboard and today's calendar entry in Statistiky.",
)
def test_t3_a4_a6_weather_ranked_regions_align_with_stats_top_sites_and_calendar(session: TestSession) -> None:
    session.router.weather_mode = "5_region_ranked"
    page = session.open_app()

    page.wait_for_function(
        "() => /Kam dnes vyrazit po dešti/i.test(document.querySelector('#page-home')?.innerText || '') "
        "&& (document.querySelector('#page-home')?.innerText || '').includes('Besednicko') "
        "&& (document.querySelector('#page-home')?.innerText || '').includes('18')"
    )
    home_txt = page.locator("#page-home").inner_text()
    rain_section = home_txt.split("Kam dnes vyrazit", 1)[1] if "Kam dnes vyrazit" in home_txt else ""
    if "Průvodce oblastmi" in rain_section:
        rain_section = rain_section.split("Průvodce oblastmi", 1)[0]
    assert 0 <= rain_section.find("Besednicko") < rain_section.find("Chlumsko"), rain_section

    now = datetime.now()
    today_ts = int(now.timestamp() * 1000)
    today_str = f"{now.day}.{now.month}.{now.year}"
    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {
                "id": today_ts,
                "date": today_str,
                "lat": 48.7945,
                "lng": 14.5530,
                "customName": "Besednice po 18mm dešti",
                "weight": "20.5",
                "nearestSite": "Besednice - Ježkovna",
            },
            {
                "id": today_ts - 1000,
                "date": today_str,
                "lat": 48.8180,
                "lng": 14.5620,
                "customName": "Chlum po 12.6mm dešti",
                "weight": "8.0",
                "nearestSite": "Chlum - Sever",
            },
        ],
    }

    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("weather_stats.json", json.dumps(backup).encode("utf-8"), "application/json")]
    )
    page.wait_for_function(
        "() => Boolean(document.querySelector('#import-options-modal.open, #app-dialog-modal.open, .custom-modal.open')) "
        "|| JSON.parse(localStorage.getItem('vltavinLovecFinds') || '[]').length > 0"
    )
    imp = locators.open_dialog(page)
    if imp.count() > 0 and imp.is_visible():
        imp.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(imp).to_be_hidden()

    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()
    st_txt = stats.inner_text()
    assert 0 <= st_txt.find("Besednice - Ježkovna") < st_txt.find("Chlum - Sever"), st_txt
    assert re.search(r"Kalendář", st_txt, re.I)

    locators.nav_button(page, "Domů").click()
    expect(page.locator("#page-home")).to_contain_text("Besednicko")


@test_case(
    area="A4+A7",
    tier=3,
    items=(16, 17, 23, 27),
    description="Diacritic-insensitive site search opens frost-risk weather alongside field status, rating, and journal across offline reload.",
)
def test_t3_a4_a7_site_weather_combined_with_field_status_journal_and_diacritic_lookup(session: TestSession) -> None:
    session.router.weather_mode = "frost_risk"
    page = session.open_app()
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        session.dismiss_startup_if_open()
        assert session.wait_for_sw_ready().get("hasController") is True

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("stepanovice")
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_contain_text("Štěpánovice")
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()

    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    expect(modal.locator("#site-weather-box")).to_contain_text(re.compile(r"mráz|promrzl|zamrzl", re.I))

    status_sel = modal.locator("select").filter(has=page.locator("option", has_text=re.compile(r"Zoráno", re.I)))
    if status_sel.count() > 0:
        opts = status_sel.first.locator("option")
        for idx in range(opts.count()):
            if re.search(r"Zoráno", opts.nth(idx).inner_text(), re.I):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    status_sel.first.select_option(val)
                    break
    star_4 = modal.get_by_role("button", name=re.compile(r"4\s*hvězd|hodnocení\s*4|★\s*4|^4$", re.I))
    if star_4.count() == 0:
        star_4 = modal.locator("[data-rating='4'], button[data-star='4']")
    if star_4.count() > 0:
        star_4.first.click()

    note = modal.get_by_label(re.compile(r"Poznámka.*návštěv|Deník|Poznámka z pole", re.I))
    if note.count() == 0:
        note = modal.get_by_placeholder(re.compile(r"návštěv|stav pole|deník", re.I))
    expect(note.first).to_be_visible()
    note.first.fill("Půda promrzlá, vrátit se po oblevě")
    modal.get_by_role("button", name=re.compile(r"Přidat návštěvu|Zapsat návštěvu|Uložit návštěvu|Uložit stav", re.I)).first.click()
    modal.locator("button[data-action='close-modals']").first.click()

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("stepanovice")
    page.locator("#sites-list-container [data-site-index]").first.click()
    off_modal = locators.site_modal(page)
    expect(off_modal).to_be_visible()
    expect(off_modal).to_contain_text("Půda promrzlá, vrátit se po oblevě")
    expect(off_modal.locator("#site-weather-box")).to_contain_text(re.compile(r"Offline data", re.I))
    expect(off_modal.locator("#site-weather-box")).to_contain_text(re.compile(r"mráz|promrzl|zamrzl", re.I))


@test_case(
    area="A4+A8",
    tier=3,
    items=(17, 28, 32),
    description="PIN app lock & Private Mode hide personal finds while keeping public 5-region Po dešti dashboard and cached weather usable.",
)
def test_t3_a4_a8_weather_cache_preserved_under_private_mode_and_pin_lock(session: TestSession) -> None:
    session.router.weather_mode = "5_region_ranked"
    page = session.open_app()
    page.wait_for_function(
        "() => (document.querySelector('#page-home')?.innerText || '').includes('Besednicko')"
    )

    modal = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    modal.locator("button[data-action='close-modals']").first.click()

    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    add_dlg = locators.add_find_modal(page)
    add_dlg.locator("#btn-loc-cross").click()
    add_dlg.locator("#find-name").fill("Tajný nález A4A8")
    add_dlg.locator("#find-weight").fill("11.1")
    add_dlg.locator("#btn-save-find").click()
    expect(add_dlg).to_be_hidden()

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)

    settings_btn = page.get_by_role("button", name=re.compile(r"Zámek|PIN|Zabezpečení|Nastavení", re.I)).first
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
    page.keyboard.press("Escape")
    expect(sdlg).to_be_hidden()

    page.reload(wait_until="networkidle")
    lock = locators.app_lock_screen(page)
    expect(lock).to_be_visible()
    lock.locator("input").first.fill("2580")
    lock.get_by_role("button", name=re.compile(r"Odemknout|Potvrdit|Vstoupit", re.I)).first.click()
    expect(lock).to_be_hidden()

    assert page.locator("#total-finds-home").inner_text().strip() != "1"
    expect(page.locator("#page-home")).to_contain_text("Besednicko")
    reloaded_modal = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    expect(reloaded_modal.locator("#site-weather-box")).to_contain_text(re.compile(r"14[.,]4\s*mm"))


@test_case(
    area="A4+A9",
    tier=3,
    items=(15, 16, 34, 43),
    description="Sunlight high-contrast theme delivers WCAG contrast on Home 5-region Po dešti table and frost-risk Site Detail with Escape restore.",
)
def test_t3_a4_a9_sunlight_theme_weather_contrast_and_frost_accessibility(session: TestSession) -> None:
    session.router.weather_mode = "5_region_ranked"
    page = session.open_app()

    activated_sunlight = False
    for _ in range(5):
        locators.theme_toggle_button(page).click()
        if page.evaluate(
            "() => document.documentElement.classList.contains('sunlight') || document.documentElement.dataset.theme === 'sunlight'"
        ):
            activated_sunlight = True
            break
    assert activated_sunlight

    page.wait_for_function(
        "() => (document.querySelector('#page-home')?.innerText || '').includes('Besednicko')"
    )
    colors = page.evaluate(
        "() => { const b = getComputedStyle(document.body); return { bg: b.backgroundColor, fg: b.color }; }"
    )
    lum_bg = _relative_luminance(colors["bg"])
    lum_fg = _relative_luminance(colors["fg"])
    assert (max(lum_bg, lum_fg) + 0.05) / (min(lum_bg, lum_fg) + 0.05) >= 10.0

    session.router.weather_mode = "frost_risk"
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    card = page.locator("#sites-list-container [data-site-index]").first
    card.focus()
    card.press("Enter")
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()

    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    expect(modal.locator("#site-weather-box")).to_contain_text(re.compile(r"mráz|promrzl|zamrzl", re.I))
    page.keyboard.press("Escape")
    expect(modal).to_be_hidden()

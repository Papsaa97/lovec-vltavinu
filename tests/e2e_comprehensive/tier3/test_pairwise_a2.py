"""Tier 3 — Pairwise E2E Tests Touching Area A2 (A2+A3 through A2+A9, 7 tests)."""

from __future__ import annotations

import json
import re
from pathlib import Path

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case


def _ensure_sw_controlled(session: TestSession, page: Page) -> None:
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        session.dismiss_startup_if_open()
        sw_info = session.wait_for_sw_ready()
    assert sw_info.get("hasController") is True, f"SW controller required: {sw_info}"


def _select_quality_preset(modal: Locator, label_pattern: str) -> None:
    pat = re.compile(label_pattern, re.I)
    radio = modal.get_by_role("radio", name=pat)
    if radio.count() > 0:
        radio.first.check()
        return
    btn = modal.get_by_role("button", name=pat)
    if btn.count() > 0:
        btn.first.click()
        return
    select = modal.locator("select").filter(has=modal.page.locator("option", has_text=pat))
    if select.count() > 0:
        opts = select.first.locator("option")
        for idx in range(opts.count()):
            if pat.search(opts.nth(idx).inner_text()):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    select.first.select_option(val)
                    return
    raise AssertionError(f"Offline quality preset {label_pattern!r} not found")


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


def _create_find(page: Page, name: str, weight: str, photos: list[dict] | None = None) -> None:
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill(name)
    dlg.locator("#find-weight").fill(weight)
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
    assert sw.count() > 0, "Private mode control not found"
    sw.first.click()


@test_case(
    area="A2+A3",
    tier=3,
    items=(8, 9, 14),
    description="Offline tile region + SW offline reload preserves IDB GPS draft recovery and Quick Pin expedition link.",
)
def test_t3_a2_a3_offline_region_plus_gps_track_autosave_and_offline_recovery(session: TestSession) -> None:
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    # Navigate to Chlum - Sever so the offline region covers the Chlum field area where GPS resumes
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    site_dlg = locators.site_modal(page)
    expect(site_dlg).to_be_visible()
    site_dlg.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.offline_tiles_button(page).click()
    off_dlg = locators.offline_modal(page)
    expect(off_dlg).to_be_visible()
    _select_quality_preset(off_dlg, r"Standard")
    off_dlg.locator("#btn-download-tiles").click()
    page.wait_for_function(
        "() => (document.querySelector('#offline-progress-label')?.innerText || '').startsWith('Hotovo')"
    )
    off_dlg.locator("button[data-action='close-modals']").first.click()

    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.8180, 14.5620, 5.0)
    session.emit_gps(48.8190, 14.5625, 5.0)
    session.emit_gps(48.8200, 14.5630, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")
    page.wait_for_function(
        """async () => {
            const db = await new Promise((res, rej) => {
                const req = indexedDB.open('lovecVltavinuDB');
                req.onsuccess = () => res(req.result);
                req.onerror = () => rej(req.error);
            });
            if (!db.objectStoreNames.contains('drafts')) { db.close(); return false; }
            const rows = await new Promise((res) => {
                const tx = db.transaction('drafts', 'readonly');
                const g = tx.objectStore('drafts').getAll();
                g.onsuccess = () => res(g.result || []);
            });
            db.close();
            return rows.some(r => Array.isArray(r.points) && r.points.length >= 3);
        }"""
    )

    locators.quick_pin_button(page).click()
    expect(locators.toast_shown(page)).to_be_visible()

    session.set_gps_default(48.8200, 14.5630, 5.0)
    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")

    rec_modal = locators.track_recovery_modal(page)
    expect(rec_modal).to_be_visible()
    rec_modal.get_by_role("button", name=re.compile(r"Pokračovat", re.I)).click()
    expect(rec_modal).to_be_hidden()

    expect(locators.track_hud(page)).to_be_visible()
    expect(page.locator("#track-hud-status")).to_contain_text("3 b.")
    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()

    tracks = session.read_idb_store("tracks")
    assert len(tracks) == 1
    finds = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds, list) and len(finds) == 1
    assert finds[0].get("needsDetails") is True
    assert finds[0].get("trackId") == tracks[0]["id"]


@test_case(
    area="A2+A4",
    tier=3,
    items=(8, 15, 17, 37),
    description="Offline SW reload preserves local .woff2 fonts, 5-region Po dešti data, and Site Detail weather cache badge.",
)
def test_t3_a2_a4_offline_shell_serves_cached_5region_and_site_weather(session: TestSession) -> None:
    session.router.weather_mode = "5_region_ranked"
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    page.wait_for_function(
        "() => (document.querySelector('#page-home')?.innerText || '').includes('Besednicko') "
        "&& (document.querySelector('#page-home')?.innerText || '').includes('18')"
    )

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    modal.locator("button[data-action='close-modals']").first.click()

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    fonts = page.evaluate(
        "async () => { await document.fonts.ready; return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/['\"]/g, '')); }"
    )
    assert "Inter" in fonts and "Rajdhani" in fonts
    assert session.router.font_cdn_requests == []
    expect(page.locator("#page-home")).to_contain_text("Besednicko")

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    off_modal = locators.site_modal(page)
    expect(off_modal).to_be_visible()
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    box_txt = off_modal.locator("#site-weather-box").inner_text()
    assert "Ideální po dešti" in box_txt
    assert re.search(r"Offline data\s*·\s*z\s*\d{2}\.\d{2}\.\s*\d{2}:\d{2}", box_txt, re.I)


@test_case(
    area="A2+A5",
    tier=3,
    items=(18, 20, 21, 39),
    description="After offline SW reload, 3-photo find gallery renders from IDB and client-side PNG catalog card & CSV export work offline.",
)
def test_t3_a2_a5_offline_reload_renders_5_photo_gallery_and_exports_card_csv(session: TestSession) -> None:
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    _create_find(
        page,
        "Offline galerie kus",
        "15.5",
        photos=[
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
            sample_data.make_upload_file("p3.png", sample_data.SKY_PNG, "image/png"),
        ],
    )

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).to_contain_text("Offline galerie kus")
    page.wait_for_function(
        "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && img.naturalWidth > 0; }"
    )
    assert len(session.read_idb_store("photos")) == 3

    card_btn = page.locator("#logbook-list").get_by_role(
        "button", name=re.compile(r"Katalogová karta|Sbírková karta|Karta", re.I)
    ).first
    expect(card_btn).to_be_visible()
    with page.expect_download() as dl_png:
        card_btn.click()
        page.wait_for_timeout(150)
        dlg = locators.open_dialog(page)
        if dlg.count() > 0 and dlg.is_visible():
            dlg.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()
    png_bytes = Path(dl_png.value.path()).read_bytes()
    session.verify_png_bytes(png_bytes, exact_width=1080, exact_height=1350)

    csv_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"CSV|Excel", re.I)).first
    expect(csv_btn).to_be_visible()
    with page.expect_download() as dl_csv:
        csv_btn.click()
        page.wait_for_timeout(150)
        dlg = locators.open_dialog(page)
        if dlg.count() > 0 and dlg.is_visible():
            dlg.get_by_role("button", name=re.compile(r"Stáhnout|Export", re.I)).first.click()
    csv_bytes = Path(dl_csv.value.path()).read_bytes()
    rows = session.verify_csv_bytes(csv_bytes, expected_delimiter=";", expect_bom=True, min_rows=2)
    assert "Offline galerie kus" in ";".join(rows[1])


@test_case(
    area="A2+A6",
    tier=3,
    items=(22, 37, 39),
    description="Offline SW reload computes extended statistics (g/km, charts, calendar) and draws Canvas density heatmap offline.",
)
def test_t3_a2_a6_offline_reload_computes_stats_calendar_and_heatmap(session: TestSession) -> None:
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    backup = sample_data.build_v4_backup_obj()
    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("b.json", json.dumps(backup).encode("utf-8"), "application/json")]
    )
    page.wait_for_function(
        "() => Boolean(document.querySelector('#import-options-modal.open, #app-dialog-modal.open, .custom-modal.open')) "
        "|| JSON.parse(localStorage.getItem('vltavinLovecFinds') || '[]').length > 0"
    )
    imp = locators.open_dialog(page)
    if imp.count() > 0 and imp.is_visible():
        imp.get_by_role("button", name=re.compile(r"Nahradit|Sloučit|Potvrdit", re.I)).first.click()
        expect(imp).to_be_hidden()

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    stats = page.locator("#stats-container")
    expect(stats).to_be_visible()
    txt = stats.inner_text()
    assert re.search(r"7[.,]0\s*g/km|7\s*g/km", txt, re.I), f"Expected 7.0 g/km offline: {txt}"
    assert "Chlum - Sever" in txt

    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    locators.site_modal(page).locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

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
    area="A2+A7",
    tier=3,
    items=(23, 24, 26, 27, 41),
    subpath=True,
    description="GitHub Pages /lovec-vltavinu/ subpath offline SW reload preserves 199 sites, field journal, polygons, and ASCII search.",
)
def test_t3_a2_a7_subpath_mount_enriched_sites_journal_polygon_and_offline_reload(session: TestSession) -> None:
    page = session.open_app("/")
    _ensure_sw_controlled(session, page)
    assert "/lovec-vltavinu/" in page.url

    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#db-total-count")).to_have_text("199")
    page.locator("#list-search-input").fill("chlum")
    page.locator("#sites-list-container [data-site-index]").first.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()

    status_sel = modal.locator("select").filter(has=page.locator("option", has_text=re.compile(r"Zoráno", re.I)))
    if status_sel.count() > 0:
        opts = status_sel.first.locator("option")
        for idx in range(opts.count()):
            if re.search(r"Zoráno", opts.nth(idx).inner_text(), re.I):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    status_sel.first.select_option(val)
                    break
    note = modal.get_by_label(re.compile(r"Poznámka.*návštěv|Deník|Poznámka z pole", re.I))
    if note.count() == 0:
        note = modal.get_by_placeholder(re.compile(r"návštěv|stav pole|deník", re.I))
    expect(note.first).to_be_visible()
    note.first.fill("Subpath polní záznam")
    modal.get_by_role("button", name=re.compile(r"Přidat návštěvu|Zapsat návštěvu|Uložit návštěvu|Uložit stav", re.I)).first.click()
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    page.locator("#page-map").get_by_role("button", name=re.compile(r"Polygon|Nakreslit|Kreslit|Oblast", re.I)).first.click()
    box = page.locator("#map").bounding_box()
    assert box is not None
    cx, cy = box["x"] + box["width"] * 0.45, box["y"] + box["height"] * 0.45
    for dx, dy in ((-35, -35), (35, -35), (35, 35), (-35, 35)):
        page.mouse.click(cx + dx, cy + dy)
        page.wait_for_timeout(90)
    page.locator("#page-map").get_by_role("button", name=re.compile(r"Dokončit|Uložit polygon|Uložit oblast|Uložit", re.I)).first.click()
    pdlg = locators.open_dialog(page)
    if pdlg.count() > 0 and pdlg.is_visible():
        pdlg.locator("input:not([type='hidden'])").first.fill("Subpath pole")
        pdlg.get_by_role("button", name=re.compile(r"Uložit|Potvrdit", re.I)).first.click()
        expect(pdlg).to_be_hidden()

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#db-total-count")).to_have_text("199")
    page.locator("#list-search-input").fill("vrabce")
    expect(page.locator("#sites-list-container")).to_contain_text("Vrábče")
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    expect(locators.site_modal(page)).to_contain_text("Subpath polní záznam")
    assert len(session.read_idb_store("polygons")) == 1
    assert session.router.subpath_escaped_requests == []


@test_case(
    area="A2+A8",
    tier=3,
    items=(28, 32, 36),
    description="Controlled SW SKIP_WAITING update banner respects PIN app lock and preserves Private Mode state after reload.",
)
def test_t3_a2_a8_sw_update_preserves_pin_lock_and_private_mode_after_skip_waiting(session: TestSession) -> None:
    assert session.server is not None
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    _create_find(page, "Soukromý před aktualizací", "10.0")
    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)

    settings_btn = page.get_by_role("button", name=re.compile(r"Zámek|PIN|Zabezpečení|Nastavení", re.I)).first
    expect(settings_btn).to_be_visible()
    settings_btn.click()
    dlg = locators.open_dialog(page)
    expect(dlg).to_be_visible()
    pin_inputs = locators.pin_setup_inputs(dlg)
    expect(pin_inputs.first).to_be_visible()
    pin_inputs.nth(0).fill("2580")
    if pin_inputs.count() >= 2:
        pin_inputs.nth(1).fill("2580")
    dlg.get_by_role("button", name=re.compile(r"Nastavit PIN|Zapnout zámek|Uložit PIN|Aktivovat", re.I)).first.click()
    _wait_for_pin_configured(page)
    assert "2580" not in json.dumps(session.read_local_storage(parse_json=False))
    page.keyboard.press("Escape")
    expect(dlg).to_be_hidden()

    orig_sw = Path(session.server.root_dir / "sw.js").read_text(encoding="utf-8")
    new_cache_name = "lovec-vltavinu-v98-a2a8"
    updated_sw = re.sub(r"const CACHE\s*=\s*['\"][^'\"]+['\"]", f"const CACHE = '{new_cache_name}'", orig_sw, count=1)
    assert updated_sw != orig_sw
    session.server.set_sw_override(updated_sw)

    page.evaluate(
        "async () => { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update(); }"
    )
    banner = locators.sw_update_banner(page)
    expect(banner).to_be_visible()
    banner.get_by_role("button", name=re.compile(r"Aktualizovat aplikaci", re.I)).click()

    lock = locators.app_lock_screen(page)
    expect(lock).to_be_visible()
    lock.locator("input").first.fill("2580")
    lock.get_by_role("button", name=re.compile(r"Odemknout|Potvrdit|Vstoupit", re.I)).first.click()
    expect(lock).to_be_hidden()

    page.wait_for_function(
        f"async () => (await caches.keys()).includes('{new_cache_name}')"
    )
    assert page.locator("#total-finds-home").inner_text().strip() != "1"


@test_case(
    area="A2+A9",
    tier=3,
    items=(33, 34, 38, 41),
    subpath=True,
    description="Offline /lovec-vltavinu/ subpath preserves sunlight theme, Lightbox 2-finger pinch-zoom, and custom 5s Undo delete.",
)
def test_t3_a2_a9_offline_subpath_sunlight_theme_undo_and_lightbox_pinch(session: TestSession) -> None:
    page = session.open_app("/")
    _ensure_sw_controlled(session, page)

    _create_find(
        page,
        "Sluneční subpath kus",
        "11.4",
        photos=[sample_data.make_upload_file("e.jpg", sample_data.EMERALD_JPG, "image/jpeg")],
    )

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

    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    assert page.evaluate(
        "() => document.documentElement.classList.contains('sunlight') || document.documentElement.dataset.theme === 'sunlight'"
    ) is True

    locators.nav_button(page, "Zápisník").click()
    page.wait_for_function(
        "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && img.naturalWidth > 0; }"
    )
    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()

    area_box = lb.locator("#lightbox-touch-area").bounding_box()
    assert area_box is not None
    cx, cy = area_box["x"] + area_box["width"] / 2, area_box["y"] + area_box["height"] / 2
    page.evaluate(
        """([cx, cy]) => {
            const area = document.querySelector('#lightbox-touch-area');
            const fire = (type, id, x, y) => area.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, isPrimary: id === 1
            }));
            fire('pointerdown', 1, cx - 20, cy);
            fire('pointerdown', 2, cx + 20, cy);
            for (const d of [45, 75]) { fire('pointermove', 1, cx - d, cy); fire('pointermove', 2, cx + d, cy); }
            fire('pointerup', 1, cx - 75, cy);
            fire('pointerup', 2, cx + 75, cy);
        }""",
        [cx, cy],
    )
    scale = float(
        page.evaluate(
            """() => {
                const img = document.querySelector('#lightbox-img');
                if (!img) return 1;
                const m = getComputedStyle(img).transform;
                if (!m || m === 'none') return 1;
                const match = m.match(/matrix\\(([^)]+)\\)/);
                if (!match) return 1;
                const nums = match[1].split(',').map(Number);
                return Math.hypot(nums[0], nums[1]);
            }"""
        )
    )
    assert scale > 1.3, f"Expected offline Lightbox pinch-zoom scale > 1.3, got {scale}"
    page.keyboard.press("Escape")
    expect(lb).to_be_hidden()

    page.locator("[data-find-action='delete']").first.click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    toast.get_by_role("button", name=re.compile(r"Zpět", re.I)).click()
    expect(page.locator("#logbook-list")).to_contain_text("Sluneční subpath kus")
    assert session.router.subpath_escaped_requests == []

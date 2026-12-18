"""Tier 4 — Real-World Czech Field Scenarios (6 multi-step end-to-end tests)."""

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


def _open_site_modal(page: Page, query: str) -> Locator:
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill(query)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    return modal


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


def _close_layer_sheet(page: Page) -> None:
    sheet = locators.layer_sheet_modal(page)
    if sheet.count() > 0 and sheet.is_visible():
        close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
        if close_btn.count() > 0:
            close_btn.first.click()
        else:
            page.keyboard.press("Escape")
        expect(sheet).to_be_hidden()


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
    area="A1+A2+A4+A7",
    tier=4,
    items=(1, 2, 3, 6, 8, 15, 16, 17, 23, 37, 39),
    description="Scenario 1: Morning planning (5-region Po dešti -> ČGS/weather/journal -> Ortofoto & DMR 5G -> named offline region -> offline field reload).",
)
def test_t4_s1_morning_planning_to_offline_field_trip(session: TestSession) -> None:
    session.router.weather_mode = "5_region_ranked"
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    # 1. Check 5-region "Kam dnes vyrazit po dešti?" ranking on Home
    page.wait_for_function(
        "() => /Kam dnes vyrazit po dešti/i.test(document.querySelector('#page-home')?.innerText || '') "
        "&& (document.querySelector('#page-home')?.innerText || '').includes('Besednicko') "
        "&& (document.querySelector('#page-home')?.innerText || '').includes('18')"
    )
    home_txt = page.locator("#page-home").inner_text()
    rain_section = home_txt.split("Kam dnes vyrazit", 1)[1] if "Kam dnes vyrazit" in home_txt else ""
    if "Průvodce oblastmi" in rain_section:
        rain_section = rain_section.split("Průvodce oblastmi", 1)[0]
    assert 0 <= rain_section.find("Besednicko") < rain_section.find("Chlumsko") < rain_section.find("Vodňansko"), rain_section

    # 2. Inspect Besednice ČGS lithology, weather countdown, and record field status + journal
    modal = _open_site_modal(page, "Besednice - Ježkovna")
    page.wait_for_function(
        "() => (document.querySelector('#site-modal')?.innerText || '').includes('deluviální') "
        "&& (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    assert re.search(r"Zbývá\s+2\s*h", modal.locator("#site-weather-box").inner_text(), re.I)

    status_sel = modal.locator("select").filter(has=page.locator("option", has_text=re.compile(r"Zoráno", re.I)))
    if status_sel.count() > 0:
        opts = status_sel.first.locator("option")
        for idx in range(opts.count()):
            if re.search(r"Zoráno", opts.nth(idx).inner_text(), re.I):
                val = opts.nth(idx).get_attribute("value")
                if val is not None:
                    status_sel.first.select_option(val)
                    break
    star_5 = modal.get_by_role("button", name=re.compile(r"5\s*hvězd|hodnocení\s*5|★\s*5|^5$", re.I))
    if star_5.count() == 0:
        star_5 = modal.locator("[data-rating='5'], button[data-star='5']")
    star_5.first.click()

    note = modal.get_by_label(re.compile(r"Poznámka.*návštěv|Deník|Poznámka z pole", re.I))
    if note.count() == 0:
        note = modal.get_by_placeholder(re.compile(r"návštěv|stav pole|deník", re.I))
    note.first.fill("Ranní plánování: čerstvě zorané slínky")
    modal.get_by_role("button", name=re.compile(r"Přidat návštěvu|Zapsat návštěvu|Uložit návštěvu|Uložit stav", re.I)).first.click()
    expect(modal).to_contain_text("Ranní plánování: čerstvě zorané slínky")

    # 3. Open map -> Layer Sheet DMR 5G + Geology, then Ortofoto for offline download
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    sheet.get_by_role("radio", name=re.compile(r"DMR\s*5G|LiDAR", re.I)).check()
    sheet.get_by_role("checkbox", name=re.compile(r"Geologi", re.I)).check()
    _close_layer_sheet(page)
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')].some(i => i.src.includes('dmr5g') && i.complete && i.naturalWidth > 0)"
    )

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("radio", name=re.compile(r"Ortofoto", re.I)).check()
    _close_layer_sheet(page)
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')].some(i => i.src.includes('ORTOFOTO_WM') && i.complete && i.naturalWidth > 0)"
    )

    # 4. Named offline region download (Detail > Přehled check -> download Standard z13-16 covering site z16 view)
    locators.offline_tiles_button(page).click()
    off_dlg = locators.offline_modal(page)
    expect(off_dlg).to_be_visible()
    _select_quality_preset(off_dlg, r"Detail")
    m_det = re.search(r"(\d+)", off_dlg.locator("#offline-plan-count").inner_text())
    assert m_det is not None, "Expected numeric Detail tile count"
    detail_cnt = int(m_det.group(1))
    _select_quality_preset(off_dlg, r"Přehled")
    m_ov = re.search(r"(\d+)", off_dlg.locator("#offline-plan-count").inner_text())
    assert m_ov is not None, "Expected numeric Přehled tile count"
    overview_cnt = int(m_ov.group(1))
    assert detail_cnt > overview_cnt

    _select_quality_preset(off_dlg, r"Standard")
    name_inp = off_dlg.get_by_label(re.compile(r"Název", re.I))
    if name_inp.count() == 0:
        name_inp = off_dlg.get_by_placeholder(re.compile(r"Název|oblast", re.I))
    name_inp.first.fill("Ranní výprava Besednice")
    off_dlg.locator("#btn-download-tiles").click()
    page.wait_for_function(
        "() => (document.querySelector('#offline-progress-label')?.innerText || '').startsWith('Hotovo')"
    )
    off_dlg.locator("button[data-action='close-modals']").first.click()

    # 5. Offline field reload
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

    off_modal = _open_site_modal(page, "Besednice - Ježkovna")
    expect(off_modal).to_contain_text("Ranní plánování: čerstvě zorané slínky")
    expect(off_modal.locator("#site-weather-box")).to_contain_text(re.compile(r"Offline data", re.I))
    off_modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')].some(i => i.src.includes('ORTOFOTO_WM') && i.complete && i.naturalWidth > 0)"
    )


@test_case(
    area="A3+A5+A6+A9",
    tier=4,
    items=(9, 10, 12, 14, 18, 19, 22, 34, 38),
    description="Scenario 2: Sunlight theme -> GPS track + 4m swath -> crash recovery -> Quick Pin -> 3-photo gallery + LxWxT + tags -> Lightbox pinch-zoom -> Stats + heatmap.",
)
def test_t4_s2_field_expedition_crash_recovery_quick_pin_and_gallery(session: TestSession) -> None:
    page = session.open_app()

    # 1. Activate Sunlight theme
    activated_sunlight = False
    for _ in range(5):
        locators.theme_toggle_button(page).click()
        if page.evaluate(
            "() => document.documentElement.classList.contains('sunlight') || document.documentElement.dataset.theme === 'sunlight'"
        ):
            activated_sunlight = True
            break
    assert activated_sunlight

    # 2. Start GPS track + 4m swath at Chlum
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    swath_4 = sheet.get_by_role("radio", name=re.compile(r"\b4\s*m\b", re.I))
    if swath_4.count() > 0:
        swath_4.first.check()
    else:
        sel = sheet.locator("select").filter(has=page.locator("option", has_text=re.compile(r"\b4\s*m\b", re.I)))
        if sel.count() > 0:
            opts = sel.first.locator("option")
            for idx in range(opts.count()):
                if re.search(r"\b4\s*m\b", opts.nth(idx).inner_text(), re.I):
                    val = opts.nth(idx).get_attribute("value")
                    if val is not None:
                        sel.first.select_option(val)
                        break
    _close_layer_sheet(page)

    session.emit_gps(48.8180, 14.5620, 5.0)
    session.emit_gps(48.8190, 14.5625, 5.0)
    session.emit_gps(48.8200, 14.5630, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('3 b.')")
    expect(page.locator("#map .leaflet-swath-pane path").first).to_be_visible()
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

    # 3. Simulate browser crash & draft recovery (persist last GPS default before reload)
    session.set_gps_default(48.8200, 14.5630, 5.0)
    page.reload(wait_until="networkidle")
    rec_modal = locators.track_recovery_modal(page)
    expect(rec_modal).to_be_visible()
    rec_modal.get_by_role("button", name=re.compile(r"Pokračovat", re.I)).click()
    expect(rec_modal).to_be_hidden()
    expect(locators.track_hud(page)).to_be_visible()
    expect(page.locator("#track-hud-status")).to_contain_text("3 b.")

    session.emit_gps(48.8210, 14.5635, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('4 b.')")

    # 4. 1-tap Quick Pin & finish track
    locators.quick_pin_button(page).click()
    expect(locators.toast_shown(page)).to_be_visible()
    page.locator("#btn-track-finish").click()
    expect(locators.track_hud(page)).to_be_hidden()
    assert len(session.read_idb_store("tracks")) == 1

    # 5. Enrich Quick Pin into 3-photo gallery + LxWxT mm + tags
    locators.nav_button(page, "Zápisník").click()
    page.locator("[data-find-action='edit']").first.click()
    dlg = locators.add_find_modal(page)
    expect(dlg).to_be_visible()
    dlg.locator("#find-name").fill("Chlumský krasavec")
    dlg.locator("#find-weight").fill("16.4")
    dlg.get_by_label(re.compile(r"Délka", re.I)).first.fill("32")
    dlg.get_by_label(re.compile(r"Šířka", re.I)).first.fill("20")
    dlg.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill("11")
    tags = dlg.get_by_label(re.compile(r"Štítky|Tagy", re.I))
    if tags.count() == 0:
        tags = dlg.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek", re.I))
    tags.first.fill("Ježek, Muzejní")

    _upload_photos(
        dlg,
        [
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
            sample_data.make_upload_file("p3.png", sample_data.SKY_PNG, "image/png"),
        ],
    )
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()
    assert len(session.read_idb_store("photos")) == 3

    # 6. Linked expedition summary & Lightbox pinch-zoom
    page.locator("#subtab-tracks").click()
    expect(page.locator("#tracks-list")).to_contain_text(re.compile(r"1\s*(vltavín|nález|ks)", re.I))

    page.locator("#subtab-finds").click()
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
            for (const d of [50, 85]) { fire('pointermove', 1, cx - d, cy); fire('pointermove', 2, cx + d, cy); }
            fire('pointerup', 1, cx - 85, cy);
            fire('pointerup', 2, cx + 85, cy);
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

    # 7. Statistiky + Density Heatmap
    page.locator("#subtab-stats").click()
    expect(page.locator("#stats-container")).to_contain_text(re.compile(r"g/km", re.I))
    locators.nav_button(page, "Mapa").click()
    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("checkbox", name=re.compile(r"Heatmap|Hustota", re.I)).check()
    _close_layer_sheet(page)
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
    area="A1+A3+A7+A9",
    tier=4,
    items=(4, 9, 13, 24, 26, 35),
    description="Scenario 3: GPX import -> custom polygon drawing -> GPS entry into Čertova Stěna -> AOPK live alert + NPR Zákaz! + haptics -> offline aopk-protected.json.gz check.",
)
def test_t4_s3_protected_reserve_alert_polygon_and_gpx_import(session: TestSession) -> None:
    page = session.open_app()
    _ensure_sw_controlled(session, page)

    # 1. Import multi-feature GPX
    locators.nav_button(page, "Zápisník").click()
    gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    if gpx_input.count() == 0:
        page.locator("#subtab-tracks").click()
        gpx_input = page.locator("#page-logbook input[type='file'][accept*='.gpx']")
    expect(gpx_input.first).to_be_attached()
    gpx_input.first.set_input_files(
        [sample_data.make_upload_file("multi.gpx", sample_data.VALID_MULTI_GPX.encode("utf-8"), "application/gpx+xml")]
    )
    preview = locators.open_dialog(page)
    expect(preview).to_be_visible()
    preview.get_by_role("button", name=re.compile(r"Importovat|Potvrdit|Uložit|Načíst", re.I)).first.click()
    expect(preview).to_be_hidden()
    assert len(session.read_idb_store("tracks")) >= 1

    # 2. Draw custom polygon at Chlum
    modal = _open_site_modal(page, "Chlum - Sever")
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
        pdlg.locator("input:not([type='hidden'])").first.fill("Pole před rezervací")
        pdlg.get_by_role("button", name=re.compile(r"Uložit|Potvrdit", re.I)).first.click()
        expect(pdlg).to_be_hidden()
    assert len(session.read_idb_store("polygons")) == 1

    # 3. Verify Čertova Stěna NPR Zákaz! + live GPS crossing alert + haptics
    cert_modal = _open_site_modal(page, "Čertova Stěna")
    expect(cert_modal.locator("#modal-risks")).to_contain_text("NPR Zákaz!")
    cert_modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    page.wait_for_timeout(250)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    sheet.get_by_role("checkbox", name=re.compile(r"Chráněn|AOPK", re.I)).check()
    _close_layer_sheet(page)

    page.evaluate("() => { window.__vibrateLog = []; window.__gpsMock.setDefaultCoords(48.6280, 14.2720, 6); }")
    locators.track_button(page).click()
    expect(locators.track_hud(page)).to_be_visible()
    session.emit_gps(48.6280, 14.2720, 5.0)
    session.emit_gps(48.6285, 14.2725, 5.0)

    page.wait_for_function(
        """() => {
            const alertBanner = document.querySelector('#aopk-track-warning:not(.hidden)');
            const pageMap = document.querySelector('#page-map');
            let nonRadarMapText = '';
            if (pageMap) {
                const walker = document.createTreeWalker(pageMap, NodeFilter.SHOW_TEXT);
                let node;
                while ((node = walker.nextNode())) {
                    const el = node.parentElement;
                    if (!el || el.closest('#radar-panel') || el.closest('.leaflet-control-attribution') || el.closest('.hidden')) continue;
                    const st = getComputedStyle(el);
                    if (st.display === 'none' || st.visibility === 'hidden') continue;
                    nonRadarMapText += ' ' + (node.nodeValue || '');
                }
            }
            const toastTxt = document.querySelector('#toast.show')?.innerText || '';
            const dlgTxt = document.querySelector('#app-dialog-modal.open')?.innerText || '';
            const combined = [alertBanner ? alertBanner.innerText : '', nonRadarMapText, toastTxt, dlgTxt].join(' ');
            return /Čertova|AOPK|chráněn|rezervac|zákaz|\\bNPR\\b|\\bNPP\\b/i.test(combined);
        }"""
    )
    assert page.evaluate("() => window.__vibrateLog.length") >= 1
    page.locator("#btn-track-finish").click()

    # 4. Offline bundled aopk-protected.json.gz verification
    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    aopk_hits_before = session.router.count_urls_matching("gis.nature.cz")

    off_cert = _open_site_modal(page, "Čertova Stěna")
    page.wait_for_function(
        "() => { const boxTxt = document.querySelector('#site-aopk-box:not(.hidden)')?.innerText || ''; "
        "return /Čertova stěna|\\bNPR\\b|chráněn|rezervac/i.test(boxTxt); }"
    )
    expect(off_cert.locator("#site-aopk-box")).to_contain_text(re.compile(r"NPR|chráněn|rezervac", re.I))
    assert session.router.count_urls_matching("gis.nature.cz") == aopk_hits_before


@test_case(
    area="A5+A7+A8",
    tier=4,
    items=(18, 19, 20, 21, 25, 28, 29, 30),
    description="Scenario 4: Private site + multi-photo find + track -> 1080x1350 PNG card (no GPS) + BOM CSV + ZIP -> Private Mode -> Merge import into clean context.",
)
def test_t4_s4_privacy_export_zip_csv_catalog_card_and_merge_restore(session: TestSession) -> None:
    page = session.open_app()

    # 1. Create private site
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-new-site").click()
    sform = locators.site_form_modal(page)
    sform.locator("#site-name").fill("Soukromý lán Trhové Sviny")
    sform.locator("#site-lat").fill("48.7200")
    sform.locator("#site-lng").fill("14.6400")
    priv_cb = sform.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    sform.locator("#btn-save-site").click()
    expect(sform).to_be_hidden()

    # 2. Record track & log rich multi-photo find at private coords
    locators.nav_button(page, "Mapa").click()
    page.evaluate("() => window.__gpsMock.setDefaultCoords(48.7200, 14.6400, 5)")
    locators.track_button(page).click()
    session.emit_gps(48.7200, 14.6400, 5.0)
    session.emit_gps(48.7210, 14.6410, 5.0)
    page.wait_for_function("() => (document.querySelector('#track-hud-status')?.innerText || '').includes('2 b.')")

    locators.add_find_button(page).click()
    fdlg = locators.add_find_modal(page)
    fdlg.locator("#btn-loc-gps").click()
    fdlg.locator("#find-name").fill("Svinský klenot")
    fdlg.locator("#find-weight").fill("17.5")
    fdlg.get_by_label(re.compile(r"Délka", re.I)).first.fill("35")
    fdlg.get_by_label(re.compile(r"Šířka", re.I)).first.fill("22")
    fdlg.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill("12")
    tags = fdlg.get_by_label(re.compile(r"Štítky|Tagy", re.I))
    if tags.count() == 0:
        tags = fdlg.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek", re.I))
    tags.first.fill("Ježek, Sběratelský")
    _upload_photos(
        fdlg,
        [
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
        ],
    )
    fdlg.locator("#btn-save-find").click()
    expect(fdlg).to_be_hidden()
    page.locator("#btn-track-finish").click()

    # 3. Export 1080x1350 PNG card (no GPS), CSV (no GPS), and ZIP archive
    locators.nav_button(page, "Zápisník").click()
    card_btn = page.locator("#logbook-list").get_by_role(
        "button", name=re.compile(r"Katalogová karta|Sbírková karta|Karta", re.I)
    ).first
    with page.expect_download() as dl_png:
        card_btn.click()
        page.wait_for_timeout(200)
        cdlg = locators.open_dialog(page)
        if cdlg.count() > 0 and cdlg.is_visible():
            cdlg.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()
    png_bytes = Path(dl_png.value.path()).read_bytes()
    session.verify_catalog_png(
        png_bytes,
        forbidden_substrings=("48.72", "14.64", "lat", "lng", "GPS"),
    )

    coord_cb = page.locator("#page-logbook").get_by_role("checkbox", name=re.compile(r"GPS|souřadnic", re.I))
    if coord_cb.count() > 0 and coord_cb.first.is_visible():
        coord_cb.first.uncheck()
    csv_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"CSV|Excel", re.I)).first
    with page.expect_download() as dl_csv:
        csv_btn.click()
        page.wait_for_timeout(200)
        cdlg = locators.open_dialog(page)
        if cdlg.count() > 0 and cdlg.is_visible():
            cbox = cdlg.get_by_role("checkbox", name=re.compile(r"GPS|souřadnic", re.I))
            if cbox.count() > 0:
                cbox.first.uncheck()
            cdlg.get_by_role("button", name=re.compile(r"Stáhnout|Export", re.I)).first.click()
    csv_bytes = Path(dl_csv.value.path()).read_bytes()
    csv_rows = session.verify_csv_bytes(csv_bytes, expected_delimiter=";", expect_bom=True, min_rows=2)
    csv_flat = ";".join(csv_rows[1])
    assert "Svinský klenot" in csv_flat and "48.72" not in csv_flat and "14.64" not in csv_flat

    zip_btn = page.locator("#page-logbook").get_by_role("button", name=re.compile(r"\.zip|ZIP", re.I)).first
    with page.expect_download() as dl_zip:
        zip_btn.click()
    zip_bytes = Path(dl_zip.value.path()).read_bytes()
    zinfo = sample_data.inspect_zip_bytes(zip_bytes)
    assert len(zinfo["photos"]) == 2 and len(zinfo["tracks"]) == 1

    # 4. Toggle Soukromý režim ON/OFF
    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    assert page.locator("#total-finds-home").inner_text().strip() != "1"
    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#sites-list-container")).not_to_contain_text("Soukromý lán Trhové Sviny")

    locators.nav_button(page, "Domů").click()
    _toggle_private_mode(page)
    expect(page.locator("#total-finds-home")).to_have_text("1")

    # 5. Merge import into clean session that already has an existing find
    with session.new_session() as s2:
        p2 = s2.open_app()
        locators.nav_button(p2, "Mapa").click()
        locators.add_find_button(p2).click()
        adlg = locators.add_find_modal(p2)
        adlg.locator("#btn-loc-cross").click()
        adlg.locator("#find-name").fill("Existující kus")
        adlg.locator("#find-weight").fill("5.5")
        adlg.locator("#btn-save-find").click()
        expect(adlg).to_be_hidden()

        locators.nav_button(p2, "Zápisník").click()
        p2.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file("s4.zip", zip_bytes, "application/zip")]
        )
        imp = locators.import_options_modal(p2)
        expect(imp).to_be_visible()
        imp.get_by_role("button", name=re.compile(r"Sloučit nové záznamy|Sloučit", re.I)).first.click()
        expect(imp).to_be_hidden()

        expect(p2.locator("#logbook-list")).to_contain_text("Existující kus")
        expect(p2.locator("#logbook-list")).to_contain_text("Svinský klenot")
        assert len(s2.read_idb_store("photos")) == 2
        assert len(s2.read_idb_store("tracks")) == 1
        s2.assert_clean()

    # 6. Coordinate-invariance check across two different GPS coordinates in the same Trhové Sviny region
    inv_photos = [
        sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
        sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
    ]
    inv_cards: list[dict] = []
    for lat_v, lng_v in ((48.7205, 14.6405), (48.7225, 14.6425)):
        locators.nav_button(page, "Mapa").click()
        expect(page.locator("#map.leaflet-container")).to_be_visible()
        session.set_gps_default(lat_v, lng_v, 5.0)
        if not page.locator("#btn-locate.gps-active").count():
            page.locator("#btn-locate").click()
            page.wait_for_function("() => document.querySelector('#btn-locate')?.classList.contains('gps-active')")
        session.emit_gps(lat_v, lng_v, 5.0)

        locators.add_find_button(page).click()
        idlg = locators.add_find_modal(page)
        expect(idlg).to_be_visible()
        idlg.locator("#btn-loc-gps").click()
        expect(idlg.locator("#location-status")).to_contain_text(f"{lat_v:.4f}")
        idlg.locator("#find-name").fill("Invarianční klenot T4")
        idlg.locator("#find-weight").fill("17.5")
        idlg.get_by_label(re.compile(r"Délka", re.I)).first.fill("35")
        idlg.get_by_label(re.compile(r"Šířka", re.I)).first.fill("22")
        idlg.get_by_label(re.compile(r"Tloušťka", re.I)).first.fill("12")
        itags = idlg.get_by_label(re.compile(r"Štítky|Tagy", re.I))
        if itags.count() == 0:
            itags = idlg.get_by_placeholder(re.compile(r"Štítk|Tag|Ježek", re.I))
        itags.first.fill("Ježek, Sběratelský")
        _upload_photos(idlg, inv_photos)
        idlg.locator("#btn-save-find").click()
        expect(idlg).to_be_hidden()

        locators.nav_button(page, "Zápisník").click()
        cbtn = page.locator("#logbook-list").get_by_role(
            "button", name=re.compile(r"Katalogová karta|Sbírková karta|Karta", re.I)
        ).first
        with page.expect_download() as dl_inv:
            cbtn.click()
            page.wait_for_timeout(200)
            cdlg_i = locators.open_dialog(page)
            if cdlg_i.count() > 0 and cdlg_i.is_visible():
                cdlg_i.get_by_role("button", name=re.compile(r"Stáhnout|Uložit|PNG", re.I)).first.click()
        inv_png = Path(dl_inv.value.path()).read_bytes()
        inv_cards.append(
            session.verify_catalog_png(
                inv_png,
                forbidden_substrings=("48.720", "48.722", "14.640", "14.642", "48.72", "14.64", "lat", "lng", "GPS"),
            )
        )

    all_finds_s4 = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(all_finds_s4, list)
    inv_finds = [f for f in all_finds_s4 if f.get("customName") == "Invarianční klenot T4"]
    assert len(inv_finds) == 2
    assert abs(float(inv_finds[0]["lat"]) - float(inv_finds[1]["lat"])) > 0.001
    assert inv_cards[0]["rgb_sha256"] == inv_cards[1]["rgb_sha256"], (
        "Catalog PNG pixels must remain coordinate-invariant across different GPS coords in the same region"
    )


@test_case(
    area="A7+A8+A9",
    tier=4,
    items=(25, 26, 28, 32, 33, 43),
    description="Scenario 5: Customized factory site + private site + find -> non-destructive reset -> delete + 5s Undo -> corrupt JSON rejection -> PBKDF2 PIN + WebAuthn unlock.",
)
def test_t4_s5_factory_reset_undo_and_app_lock_protection(session: TestSession) -> None:
    session.enable_virtual_webauthn()
    page = session.open_app()

    # 1. Create private site & customize factory site
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-new-site").click()
    sform = locators.site_form_modal(page)
    sform.locator("#site-name").fill("Tajná pískovna T4")
    sform.locator("#site-lat").fill("48.8400")
    sform.locator("#site-lng").fill("14.5300")
    priv_cb = sform.get_by_role("checkbox", name=re.compile(r"Soukrom|Tajn", re.I))
    if priv_cb.count() > 0:
        priv_cb.first.check()
    sform.locator("#btn-save-site").click()
    expect(sform).to_be_hidden()

    chlum = _open_site_modal(page, "Chlum - Sever")
    chlum.locator("#btn-edit-site").click()
    ef = locators.site_form_modal(page)
    ef.locator("#site-short").fill("Dočasná poznámka T4")
    ef.locator("#btn-save-site").click()
    expect(ef).to_be_hidden()

    # 2. Log a find
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    fdlg = locators.add_find_modal(page)
    fdlg.locator("#btn-loc-cross").click()
    fdlg.locator("#find-name").fill("Chráněný kus T4")
    fdlg.locator("#find-weight").fill("13.0")
    fdlg.locator("#btn-save-find").click()
    expect(fdlg).to_be_hidden()

    # 3. Non-destructive factory DB reset via custom #app-dialog-modal
    locators.nav_button(page, "Databáze").click()
    page.locator("#btn-reset-db").click()
    cdlg = locators.app_dialog_modal(page)
    expect(cdlg).to_be_visible()
    assert session.native_dialogs == []
    cdlg.get_by_role("button", name=re.compile(r"Potvrdit|Obnovit|Reset|Ano", re.I)).first.click()
    expect(cdlg).to_be_hidden()

    expect(page.locator("#db-total-count")).to_have_text("199")
    page.locator("#list-search-input").fill("Chlum - Sever")
    expect(page.locator("#sites-list-container")).not_to_contain_text("Dočasná poznámka T4")

    priv_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Soukrom|Moje místa", re.I))
    if priv_tab.count() == 0:
        priv_tab = page.locator("#page-list").get_by_role("button", name=re.compile(r"Soukrom|Moje místa", re.I))
    expect(priv_tab.first).to_be_visible()
    priv_tab.first.click()
    page.locator("#list-search-input").fill("")
    expect(page.locator("#sites-list-container")).to_contain_text("Tajná pískovna T4")

    # 4. Delete find + 5s [Zpět] Undo restore
    locators.nav_button(page, "Zápisník").click()
    page.locator("[data-find-action='delete']").first.click()
    del_dlg = locators.app_dialog_modal(page)
    expect(del_dlg).to_be_visible()
    del_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(del_dlg).to_be_hidden()

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    toast.get_by_role("button", name=re.compile(r"Zpět", re.I)).click()
    expect(page.locator("#logbook-list")).to_contain_text("Chráněný kus T4")

    # 5. Corrupt [] and broken JSON import rejection without wipe
    for fname, body in (
        ("empty.json", sample_data.EMPTY_ARRAY_JSON),
        ("broken.json", sample_data.CORRUPT_BROKEN_JSON),
    ):
        page.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file(fname, body.encode("utf-8"), "application/json")]
        )
        edlg = locators.app_dialog_modal(page)
        expect(edlg).to_be_visible()
        assert session.native_dialogs == []
        edlg.get_by_role("button", name=re.compile(r"Rozumím|OK|Zavřít", re.I)).first.click()
        expect(edlg).to_be_hidden()
        expect(page.locator("#logbook-list")).to_contain_text("Chráněný kus T4")

    # 6. Enable PBKDF2 PIN + WebAuthn biometric lock & verify unlock on reload
    locators.nav_button(page, "Domů").click()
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

    bio_btn = sdlg.get_by_role("button", name=re.compile(r"Biometri|otisk|WebAuthn|Touch\s*ID|Face\s*ID", re.I))
    if bio_btn.count() > 0:
        bio_btn.first.click()
        page.wait_for_timeout(350)
    page.keyboard.press("Escape")
    expect(sdlg).to_be_hidden()

    assert "2580" not in json.dumps(session.read_local_storage(parse_json=False))

    page.reload(wait_until="networkidle")
    lock = locators.app_lock_screen(page)
    expect(lock).to_be_visible()

    lock.locator("input").first.fill("0000")
    lock.get_by_role("button", name=re.compile(r"Odemknout|Potvrdit|Vstoupit", re.I)).first.click()
    expect(lock).to_be_visible()

    bio_unlock = lock.get_by_role("button", name=re.compile(r"Biometri|otisk|WebAuthn", re.I))
    if bio_unlock.count() > 0 and bio_unlock.first.is_visible():
        bio_unlock.first.click()
    else:
        lock.locator("input").first.fill("2580")
        lock.get_by_role("button", name=re.compile(r"Odemknout|Potvrdit|Vstoupit", re.I)).first.click()
    expect(lock).to_be_hidden()

    expect(page.locator("#total-finds-home")).to_have_text("1")


@test_case(
    area="A2+A7+A9",
    tier=4,
    items=(27, 36, 37, 39, 41, 43),
    subpath=True,
    description="Scenario 6: /lovec-vltavinu 301 redirect -> keyboard tour & modal focus trap + ASCII search -> SW update banner SKIP_WAITING -> offline subpath reload.",
)
def test_t4_s6_github_pages_subpath_sw_update_and_a11y_keyboard_tour(session: TestSession) -> None:
    assert session.server is not None
    page = session.page

    # 1. Subpath 301 redirect & boot
    page.goto(f"{session.base_url}/lovec-vltavinu", wait_until="networkidle")
    assert page.url.endswith("/lovec-vltavinu/"), f"Expected 301 redirect, got {page.url}"
    session.dismiss_startup_if_open()
    _ensure_sw_controlled(session, page)

    # 2. Keyboard navigation & focus trap + focus restoration
    help_btn = page.locator("#btn-open-help")
    help_btn.focus()
    help_btn.press("Enter")
    help_dlg = locators.open_dialog(page)
    expect(help_dlg).to_be_visible()

    for _ in range(6):
        page.keyboard.press("Tab")
        assert page.evaluate("() => Boolean(document.activeElement && document.activeElement.closest('#help-modal'))")
    page.keyboard.press("Escape")
    expect(help_dlg).to_be_hidden()
    assert page.evaluate("() => document.activeElement?.id === 'btn-open-help'")

    # 3. Keyboard tab to Databáze & ASCII diacritic search
    db_nav = locators.nav_button(page, "Databáze")
    db_nav.focus()
    db_nav.press("Enter")
    expect(page.locator("#db-total-count")).to_have_text("199")

    page.locator("#list-search-input").fill("certova stena")
    expect(page.locator("#sites-list-container")).to_contain_text("Čertova Stěna")
    page.locator("#list-search-input").fill("zumberk")
    expect(page.locator("#sites-list-container")).to_contain_text("Žumberk")

    # 4. Trigger SW update via sw_override & controlled SKIP_WAITING
    orig_sw = Path(session.server.root_dir / "sw.js").read_text(encoding="utf-8")
    new_cache_name = "lovec-vltavinu-v97-t4s6"
    updated_sw = re.sub(r"const CACHE\s*=\s*['\"][^'\"]+['\"]", f"const CACHE = '{new_cache_name}'", orig_sw, count=1)
    assert updated_sw != orig_sw
    session.server.set_sw_override(updated_sw)

    page.evaluate("() => { window.__beforeSwReload = true; }")
    page.evaluate(
        "async () => { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update(); }"
    )
    banner = locators.sw_update_banner(page)
    expect(banner).to_be_visible()
    banner.get_by_role("button", name=re.compile(r"Aktualizovat aplikaci", re.I)).click()
    page.wait_for_function("() => window.__beforeSwReload === undefined")
    page.wait_for_load_state("networkidle")
    page.wait_for_function(
        f"async () => (await caches.keys()).includes('{new_cache_name}')"
    )
    session.dismiss_startup_if_open()

    # 5. Offline subpath reload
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
    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#db-total-count")).to_have_text("199")
    assert session.router.subpath_escaped_requests == [], (
        f"Requests escaped subpath: {session.router.subpath_escaped_requests}"
    )

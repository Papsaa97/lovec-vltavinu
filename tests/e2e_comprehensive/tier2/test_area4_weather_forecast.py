"""Tier 2 — Area A4: Weather Dashboard, Field Conditions & Cache Boundary/Error Tests (5 tests)."""

from __future__ import annotations

import re

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A4"


def _open_app_clean(session: TestSession) -> Page:
    page = session.open_app()
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    return page


def _open_site_modal(page: Page, site_name: str) -> Locator:
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill(site_name)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    return modal


@test_case(
    area=AREA,
    tier=2,
    items=(15, 17),
    description="Open-Meteo HTTP 500 and offline states fail gracefully on Home dashboard & Site Detail and recover online.",
)
def test_t2_a4_weather_batch_failure_offline_and_http_500(session: TestSession) -> None:
    session.ignore_console_error("status of 500")
    session.router.weather_mode = "error_500"
    page = _open_app_clean(session)

    # Wait for SW controller so we can also test offline reload cleanly
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
        )
        session.dismiss_startup_if_open()
        session.wait_for_sw_ready()

    home_txt = page.locator("#page-home").inner_text()
    assert "Kam dnes vyrazit po dešti" in home_txt
    for forbidden in ("NaN", "undefined", "null"):
        assert forbidden not in home_txt
    expect(page.locator("#total-finds-home")).to_have_text("0")

    # Site Detail during HTTP 500 must settle cleanly without "NaN" / "undefined"
    modal = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    badge_txt = modal.locator("#weather-badge").inner_text()
    assert re.search(r"Offline|Nedostupné|Chyba", badge_txt, re.I), f"Unexpected 500 badge: {badge_txt!r}"
    assert "NaN" not in modal.locator("#site-weather-box").inner_text()
    modal.locator("button[data-action='close-modals']").first.click()
    expect(modal).to_be_hidden()

    # Online recovery for another site
    session.router.weather_mode = "ideal_after_rain"
    modal_ok = _open_site_modal(page, "Besednice - Ježkovna")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    modal_ok.locator("button[data-action='close-modals']").first.click()

    # True offline for uncached site ("Vrábče - Nová Hospoda")
    page.wait_for_load_state("networkidle")
    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    offline_modal = _open_site_modal(page, "Vrábče - Nová Hospoda")
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    expect(offline_modal.locator("#weather-badge")).to_contain_text(re.compile(r"Offline", re.I))


@test_case(
    area=AREA,
    tier=2,
    items=(16,),
    description="Minimal v3 Open-Meteo payload (without soil temp, sunshine, or sunrise/sunset) renders cleanly without NaN.",
)
def test_t2_a4_minimal_v3_weather_payload_compat(session: TestSession) -> None:
    session.router.weather_mode = "minimal_v3_compat"
    page = _open_app_clean(session)
    modal = _open_site_modal(page, "Chlum - Sever")

    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    box_text = modal.locator("#site-weather-box").inner_text()
    assert re.search(r"14[.,]6\s*°?C", modal.locator("#weather-badge").inner_text())
    assert re.search(r"12[.,]6\s*mm", box_text), f"Expected 12.6 mm 72h rain in weather box: {box_text}"
    for forbidden in ("NaN", "undefined", "Invalid Date", "mráz", "promrzl"):
        assert forbidden.lower() not in box_text.lower(), f"Unexpected token {forbidden!r} in minimal box: {box_text}"


@test_case(
    area=AREA,
    tier=2,
    items=(17,),
    description="vltavinWeatherCache_v1 enforces max 30 LRU entries and evicts oldest unvisited coordinates.",
)
def test_t2_a4_weather_cache_lru_cap_30_entries(session: TestSession) -> None:
    session.router.weather_mode = "ideal_after_rain"
    page = _open_app_clean(session)
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
        )
        session.dismiss_startup_if_open()
        session.wait_for_sw_ready()

    locators.nav_button(page, "Databáze").click()
    cards = page.locator("#sites-list-container [data-site-index]")
    expect(cards.first).to_be_visible()

    opened_names: list[str] = []
    idx = 0
    while idx < cards.count() and len(opened_names) < 35:
        card = cards.nth(idx)
        site_name = card.locator(".font-bold").first.inner_text().strip()
        card.click()
        modal = locators.site_modal(page)
        expect(modal).to_be_visible()
        page.wait_for_function(
            "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
        )
        opened_names.append(site_name)
        modal.locator("button[data-action='close-modals']").first.click()
        expect(modal).to_be_hidden()
        idx += 1

    cache_obj = session.read_local_storage("vltavinWeatherCache_v1")
    assert cache_obj is not None
    entry_count = len(cache_obj) if isinstance(cache_obj, (list, dict)) else 0
    assert entry_count == 30, f"Expected LRU weather cache capped at exactly 30 entries, got {entry_count}"

    # Verify LRU eviction: offline, oldest site (opened first) was evicted, newest site remains cached
    first_site = opened_names[0]
    last_site = opened_names[-1]
    assert first_site != last_site

    page.wait_for_load_state("networkidle")
    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    newest_modal = _open_site_modal(page, last_site)
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    assert "Ideální po dešti" in newest_modal.locator("#site-weather-box").inner_text()
    newest_modal.locator("button[data-action='close-modals']").first.click()

    oldest_modal = _open_site_modal(page, first_site)
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    expect(oldest_modal.locator("#weather-badge")).to_have_text(re.compile(r"^Offline$", re.I))


@test_case(
    area=AREA,
    tier=2,
    items=(17,),
    description="Weather cache entries older than 7 days are treated as expired both online and offline.",
)
def test_t2_a4_stale_cache_over_7_days_expiry(session: TestSession) -> None:
    session.router.weather_mode = "ideal_after_rain"
    page = _open_app_clean(session)
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
        )
        session.dismiss_startup_if_open()
        session.wait_for_sw_ready()

    modal = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    modal.locator("button[data-action='close-modals']").first.click()
    assert session.read_local_storage("vltavinWeatherCache_v1") is not None

    # Age all timestamps inside vltavinWeatherCache_v1 back by 8 days (> 7 days TTL)
    age_script = """() => {
        const raw = localStorage.getItem('vltavinWeatherCache_v1');
        if (!raw) throw new Error('Missing vltavinWeatherCache_v1');
        const oldTs = Date.now() - 8 * 24 * 3600 * 1000;
        const patch = (obj) => {
            if (!obj || typeof obj !== 'object') return obj;
            for (const k of ['ts', 'timestamp', 'fetchedAt', 'updatedAt', 'cachedAt', 'time']) {
                if (typeof obj[k] === 'number') obj[k] = oldTs;
            }
            for (const v of Object.values(obj)) {
                if (v && typeof v === 'object') patch(v);
            }
            return obj;
        };
        const data = patch(JSON.parse(raw));
        localStorage.setItem('vltavinWeatherCache_v1', JSON.stringify(data));
    }"""
    page.evaluate(age_script)

    # Reload while online with changed weather -> stale cache must refresh from Open-Meteo
    session.router.weather_mode = "raining_now"
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()
    modal2 = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Právě prší')"
    )
    modal2.locator("button[data-action='close-modals']").first.click()

    # Age cache > 7 days again and reload offline -> expired cache must NOT display stale rating
    page.evaluate(age_script)
    page.wait_for_load_state("networkidle")
    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => !(document.querySelector('#storage-indicator')?.textContent || '').includes('počítám')"
    )
    session.dismiss_startup_if_open()

    offline_modal = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    offline_txt = offline_modal.locator("#site-weather-box").inner_text()
    assert "Právě prší" not in offline_txt, f"Expired >7d weather entry must not display offline: {offline_txt}"
    assert re.search(r"Offline|zastaral|vypršel", offline_txt, re.I)


@test_case(
    area=AREA,
    tier=2,
    items=(15,),
    description="Clicking a region inside Home 'Kam dnes vyrazit po dešti?' navigates to Map or filtered Database.",
)
def test_t2_a4_home_dashboard_region_click_navigates_to_map_or_list(session: TestSession) -> None:
    session.router.weather_mode = "5_region_ranked"
    page = _open_app_clean(session)

    page.wait_for_function(
        """() => {
            const home = document.querySelector('#page-home');
            if (!home) return false;
            const txt = home.innerText;
            return txt.includes('18') && txt.includes('Besednicko') && txt.includes('Vodňansko');
        }"""
    )

    # Click Besednicko specifically inside the "Kam dnes vyrazit po dešti?" dashboard container/siblings
    clicked = page.evaluate(
        """() => {
            const home = document.querySelector('#page-home');
            if (!home) return false;
            const guideHeading = [...home.querySelectorAll('h2, h3, h4, div, span, p')]
                .find(el => /Průvodce oblastmi/i.test((el.textContent || '').trim()) && (el.children.length === 0 || el.tagName.startsWith('H')));

            const containers = [...home.querySelectorAll('section, div, table')];
            let dash = containers.find(el => {
                const t = el.innerText || '';
                return /Kam dnes vyrazit po dešti/i.test(t) &&
                    !/Průvodce oblastmi/i.test(t) &&
                    t.includes('Besednicko') &&
                    t.includes('Vodňansko');
            });

            if (!dash) {
                const headings = [...home.querySelectorAll('h2, h3, h4, div, span, p')]
                    .filter(el => /Kam dnes vyrazit po dešti/i.test((el.textContent || '').trim()));
                const dashHeading = headings[headings.length - 1];
                if (dashHeading) {
                    let sib = dashHeading.nextElementSibling;
                    while (sib) {
                        if (guideHeading && (sib === guideHeading || sib.contains(guideHeading))) break;
                        const st = sib.innerText || '';
                        if (st.includes('Besednicko') && st.includes('Vodňansko')) {
                            dash = sib;
                            break;
                        }
                        sib = sib.nextElementSibling;
                    }
                }
            }
            if (!dash) return false;
            const targets = [...dash.querySelectorAll('button, a, tr, [role="button"], [data-region], [data-weather-region], div')];
            const besedRow = targets.find(el => el !== dash && /Besednicko/i.test(el.innerText || '') && !/Chlumsko/i.test(el.innerText || ''));
            if (!besedRow) return false;
            besedRow.click();
            return true;
        }"""
    )
    assert clicked is True, "Could not locate clickable Besednicko row inside 'Kam dnes vyrazit po dešti?' dashboard"

    page.wait_for_timeout(300)
    on_map = page.locator("#page-map.active").is_visible()
    on_list = page.locator("#page-list.active").is_visible()
    assert on_map or on_list, "Clicking dashboard region row must navigate to Map (#page-map) or Database (#page-list)"

    if on_list:
        expect(page.locator("#sites-list-container")).to_contain_text("Besednice")
    else:
        expect(page.locator("#map.leaflet-container")).to_be_visible()
        expect(page.locator("#radar-text")).to_contain_text(re.compile(r"Besednice", re.I))

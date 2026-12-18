"""Tier 1 — Area A4: Weather Dashboard ('Po dešti'), Field Conditions & Local Cache (6 tests)."""

from __future__ import annotations

import re

from playwright.sync_api import Locator, Page, expect

from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A4"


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
    tier=1,
    items=(15,),
    description="Home displays 5-region 'Kam dnes vyrazit po dešti?' dashboard ranked descending by 72h rainfall.",
)
def test_t1_a4_home_five_region_after_rain_ranking(session: TestSession) -> None:
    session.router.weather_mode = "5_region_ranked"
    page = session.open_app()

    heading = page.locator("#page-home").get_by_text(re.compile(r"Kam dnes vyrazit po dešti", re.I)).first
    expect(heading).to_be_visible()

    page.wait_for_function(
        """() => {
            const home = document.querySelector('#page-home');
            if (!home) return false;
            const txt = home.innerText;
            return txt.includes('18') && txt.includes('12') && txt.includes('Vodňansko');
        }"""
    )
    assert session.router.count_urls_matching("api.open-meteo.com") >= 1

    dashboard_text = page.evaluate(
        """() => {
            const home = document.querySelector('#page-home');
            if (!home) return '';
            const candidates = [...home.querySelectorAll('section, div, table')];
            for (const el of candidates) {
                const t = el.innerText || '';
                if (
                    /Kam dnes vyrazit po dešti/i.test(t) &&
                    !/Průvodce oblastmi/i.test(t) &&
                    t.includes('Besednicko') &&
                    t.includes('Chlumsko') &&
                    t.includes('Vodňansko')
                ) {
                    return t;
                }
            }
            const full = home.innerText || '';
            const startIdx = full.search(/Kam dnes vyrazit po dešti/i);
            if (startIdx < 0) return '';
            let slice = full.slice(startIdx);
            const endIdx = slice.search(/Průvodce oblastmi/i);
            if (endIdx > 0) slice = slice.slice(0, endIdx);
            return (slice.includes('Besednicko') && slice.includes('Chlumsko') && slice.includes('Vodňansko')) ? slice : '';
        }"""
    )
    assert dashboard_text, "Could not locate isolated 'Kam dnes vyrazit po dešti?' dashboard container"

    ordered_regions = ["Besednicko", "Chlumsko", "Vrábče", "Morava", "Vodňansko"]
    positions = [dashboard_text.find(name) for name in ordered_regions]
    assert all(p >= 0 for p in positions), f"Missing region in dashboard: {dashboard_text!r}"
    assert positions == sorted(positions), f"Expected descending 72h rainfall order {ordered_regions}, got {positions} in:\n{dashboard_text}"
    assert re.search(r"18([.,]0)?\s*mm", dashboard_text)
    assert re.search(r"12[.,]6\s*mm", dashboard_text)
    assert re.search(r"4[.,]2\s*mm", dashboard_text)


@test_case(
    area=AREA,
    tier=1,
    items=(16,),
    description="Site Detail shows 'Ideální po dešti' with 72h rainfall, soil temperature, and sunshine duration.",
)
def test_t1_a4_site_weather_ideal_after_rain_and_sunshine(session: TestSession) -> None:
    session.router.weather_mode = "ideal_after_rain"
    page = session.open_app()
    modal = _open_site_modal(page, "Chlum - Sever")

    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    expect(modal.locator("#weather-metrics")).to_be_visible()
    box_text = modal.locator("#site-weather-box").inner_text()
    assert re.search(r"14[.,]4\s*mm", box_text), f"Expected 14.4 mm 72h rain in weather box: {box_text}"
    assert re.search(r"7[.,]4\s*°?C", box_text), f"Expected 7.4 °C soil temp in weather box: {box_text}"
    assert re.search(
        r"(?:slun[^\n]*[45]([.,]\d)?\s*h|[45]([.,]\d)?\s*h[^\n]*slun|5([.,]0)?\s*h)",
        box_text,
        re.I,
    ), f"Expected ~5 h sunshine in weather box: {box_text}"
    assert not re.search(r"mráz|promrzl", box_text, re.I)


@test_case(
    area=AREA,
    tier=1,
    items=(16,),
    description="Sub-zero soil_temperature_0cm triggers visible frost/frozen-ground warning in Site Detail.",
)
def test_t1_a4_frost_risk_warning_on_frozen_soil(session: TestSession) -> None:
    session.router.weather_mode = "frost_risk"
    page = session.open_app()
    modal = _open_site_modal(page, "Chlum - Sever")

    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    box_text = modal.locator("#site-weather-box").inner_text()
    assert re.search(r"mráz|promrzl|zamrzl", box_text, re.I), f"Expected frost warning in weather box: {box_text}"
    assert re.search(r"-\s*2[.,]4\s*°?C", box_text), f"Expected -2.4 °C soil temp in weather box: {box_text}"


@test_case(
    area=AREA,
    tier=1,
    items=(16,),
    description="Site Detail calculates remaining daylight countdown to today's sunset ('Zbývá ~2 h 15 min světla').",
)
def test_t1_a4_daylight_sunset_countdown_calculation(session: TestSession) -> None:
    session.router.weather_mode = "ideal_after_rain"
    page = session.open_app()
    modal = _open_site_modal(page, "Chlum - Sever")

    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    box_text = modal.locator("#site-weather-box").inner_text()
    assert re.search(
        r"Zbývá\s*~?\s*2\s*h\s*1[23456]\s*min\s*světla", box_text, re.I
    ), f"Expected 'Zbývá ~2 h 15 min světla' countdown, got: {box_text}"


@test_case(
    area=AREA,
    tier=1,
    items=(17,),
    description="Weather results persist in localStorage vltavinWeatherCache_v1 and render offline with timestamp badge.",
)
def test_t1_a4_localstorage_weather_cache_offline_fallback(session: TestSession) -> None:
    session.router.weather_mode = "ideal_after_rain"
    page = session.open_app()
    sw_info = session.wait_for_sw_ready()
    if not sw_info.get("hasController"):
        page.reload(wait_until="networkidle")
        session.dismiss_startup_if_open()
        session.wait_for_sw_ready()

    modal = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Ideální po dešti')"
    )
    cache_obj = session.read_local_storage("vltavinWeatherCache_v1")
    assert cache_obj is not None and len(cache_obj) >= 1, f"Expected vltavinWeatherCache_v1 populated: {cache_obj}"

    modal.locator("button[data-action='close-modals']").first.click()
    session.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    session.dismiss_startup_if_open()

    offline_modal = _open_site_modal(page, "Chlum - Sever")
    page.wait_for_function(
        "() => !(document.querySelector('#weather-badge')?.textContent || '').includes('Zjišťuji')"
    )
    box_text = offline_modal.locator("#site-weather-box").inner_text()
    assert "Ideální po dešti" in box_text, f"Expected cached weather rating offline: {box_text}"
    assert re.search(r"14[.,]4\s*mm", box_text), f"Expected cached 72h rain offline: {box_text}"
    assert re.search(
        r"Offline data\s*·\s*z\s*\d{2}\.\d{2}\.\s*\d{2}:\d{2}", box_text, re.I
    ), f"Expected 'Offline data · z DD.MM. HH:MM' timestamp badge, got: {box_text}"


@test_case(
    area=AREA,
    tier=1,
    items=(16,),
    description="Weather ratings distinguish 'Právě prší' during active rain and 'Blíží se déšť' on upcoming precipitation.",
)
def test_t1_a4_raining_now_and_dry_upcoming_badges(session: TestSession) -> None:
    session.router.weather_mode = "raining_now"
    page = session.open_app()
    modal = _open_site_modal(page, "Chlum - Sever")

    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Právě prší')"
    )
    expect(modal.locator("#site-weather-box")).to_contain_text(re.compile(r"6[.,]8\s*°?C"))
    modal.locator("button[data-action='close-modals']").first.click()
    expect(modal).to_be_hidden()

    session.router.weather_mode = "dry_upcoming"
    moravia_modal = _open_site_modal(page, "Slavice")
    page.wait_for_function(
        "() => (document.querySelector('#weather-badge')?.textContent || '').includes('Blíží se déšť')"
    )
    expect(moravia_modal.locator("#site-weather-box")).to_contain_text(re.compile(r"8[.,]8\s*mm"))
    expect(moravia_modal.locator("#site-weather-box")).to_contain_text(re.compile(r"7[.,]4\s*°?C"))

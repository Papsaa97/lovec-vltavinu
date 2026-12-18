"""Tier 1 — Area A1: Czech GIS Maps, Overlays, Layer Sheet & Clustering (6 tests)."""

from __future__ import annotations

import re

from playwright.sync_api import Page, expect

from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A1"


def _open_map(session: TestSession) -> Page:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()
    return page


def _open_site_from_database(page: Page, query_text: str):
    locators.nav_button(page, "Databáze").click()
    search_input = page.locator("#list-search-input")
    expect(search_input).to_be_visible()
    search_input.fill(query_text)
    card = page.locator("#sites-list-container [data-site-index]").first
    expect(card).to_be_visible()
    card.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    return modal


def _close_layer_sheet_if_open(page: Page) -> None:
    sheet = locators.layer_sheet_modal(page)
    if sheet.count() > 0 and sheet.is_visible():
        close_btn = sheet.get_by_role("button", name=re.compile(r"Zavřít|Hotovo|Použít", re.I))
        if close_btn.count() > 0:
            close_btn.first.click()
        else:
            page.keyboard.press("Escape")
        expect(sheet).to_be_hidden()


@test_case(
    area=AREA,
    tier=1,
    items=(1, 2, 6),
    description="Layer Sheet switches base maps including ČÚZK Ortofoto ČR and ČÚZK DMR 5G LiDAR relief.",
)
def test_t1_a1_layer_sheet_base_maps_cuzk_ortofoto_dmr5g(session: TestSession) -> None:
    page = _open_map(session)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()

    for label_re in (r"Základní\s*\(OSM\)", r"Satelitní", r"Vrstevnice|TOPO", r"Ortofoto", r"DMR\s*5G|LiDAR"):
        expect(sheet.get_by_role("radio", name=re.compile(label_re, re.I))).to_be_visible()

    ortofoto_radio = sheet.get_by_role("radio", name=re.compile(r"Ortofoto", re.I))
    ortofoto_radio.check()
    expect(ortofoto_radio).to_be_checked()

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('ORTOFOTO_WM') && img.complete && img.naturalWidth > 0)"
    )
    assert session.router.count_urls_matching("ags.cuzk.gov.cz") > 0
    assert session.router.count_urls_matching("ORTOFOTO_WM") > 0

    badge_text = page.locator("#layer-badge").inner_text().strip()
    assert badge_text and badge_text.upper() != "OSM", f"Expected non-OSM badge for Ortofoto, got {badge_text!r}"

    ortofoto_filter = page.evaluate(
        "() => { const img = [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".find(i => i.src.includes('ORTOFOTO_WM')); "
        "return img ? getComputedStyle(img.closest('.leaflet-layer')).filter : ''; }"
    )
    assert "invert" not in (ortofoto_filter or ""), f"Aerial Ortofoto must not be inverted: {ortofoto_filter}"

    if not sheet.is_visible():
        locators.layer_sheet_button(page).click()
        expect(sheet).to_be_visible()

    dmr_radio = sheet.get_by_role("radio", name=re.compile(r"DMR\s*5G|LiDAR", re.I))
    dmr_radio.check()
    expect(dmr_radio).to_be_checked()

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('dmr5g') && img.complete && img.naturalWidth > 0)"
    )
    assert session.router.count_urls_matching("dmr5g/ImageServer/exportImage") > 0
    assert session.router.count_urls_matching("GrayscaleHillshade") > 0
    assert page.locator("#layer-badge").inner_text().strip().upper() != badge_text.upper()


@test_case(
    area=AREA,
    tier=1,
    items=(3, 6),
    description="ČGS geology overlay renders with adjustable opacity and Site Detail displays ČGS lithology from /identify.",
)
def test_t1_a1_geology_overlay_opacity_and_identify(session: TestSession) -> None:
    page = _open_map(session)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()

    geo_checkbox = sheet.get_by_role("checkbox", name=re.compile(r"Geologi", re.I))
    geo_checkbox.check()
    expect(geo_checkbox).to_be_checked()

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('mapy.geology.cz') && img.complete && img.naturalWidth > 0)"
    )
    assert session.router.count_urls_matching("mapy.geology.cz") > 0

    slider = sheet.get_by_role("slider", name=re.compile(r"geolog|průhlednost", re.I)).first
    if slider.count() == 0:
        slider = sheet.get_by_role("slider").first
    expect(slider).to_be_visible()
    max_val = float(slider.get_attribute("max") or "1")
    target_val = "40" if max_val > 2 else "0.4"
    slider.fill(target_val)
    slider.dispatch_event("input")
    slider.dispatch_event("change")

    layer_opacity = page.evaluate(
        "() => { const img = [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".find(i => i.src.includes('mapy.geology.cz')); "
        "return img ? parseFloat(getComputedStyle(img.closest('.leaflet-layer')).opacity) : null; }"
    )
    assert layer_opacity is not None and 0.3 <= layer_opacity <= 0.5, f"Unexpected geology opacity: {layer_opacity}"

    prefs = session.read_local_storage("vltavinMapPrefs_v1")
    assert isinstance(prefs, dict), f"Missing vltavinMapPrefs_v1 in localStorage: {prefs}"

    _close_layer_sheet_if_open(page)
    modal = _open_site_from_database(page, "Besednice - Ježkovna")

    page.wait_for_function(
        "() => (document.querySelector('#site-modal')?.innerText || '').includes('deluviální')"
    )
    modal_text = modal.inner_text()
    assert "písčito-hlinitý až hlinito-písčitý sediment" in modal_text
    assert "KVARTÉR" in modal_text
    assert session.router.count_urls_matching("mapy.geology.cz") >= 2


@test_case(
    area=AREA,
    tier=1,
    items=(4, 6),
    description="AOPK protected areas overlay renders on map and Čertova Stěna displays NPR Zákaz! and AOPK warning.",
)
def test_t1_a1_aopk_overlay_and_certova_stena_warning(session: TestSession) -> None:
    page = _open_map(session)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()

    aopk_checkbox = sheet.get_by_role("checkbox", name=re.compile(r"Chráněn|AOPK", re.I))
    aopk_checkbox.check()
    expect(aopk_checkbox).to_be_checked()

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('gis.nature.cz') && img.complete && img.naturalWidth > 0)"
    )
    assert session.router.count_urls_matching("gis.nature.cz") > 0

    _close_layer_sheet_if_open(page)
    modal = _open_site_from_database(page, "Čertova Stěna")
    assert "NPR Zákaz!" in modal.locator("#modal-risks").inner_text()

    page.wait_for_function(
        "() => { const txt = document.querySelector('#site-modal')?.innerText || ''; "
        "return txt.includes('Čertova stěna-Luč') || (txt.includes('NPR') && txt.includes('AOPK')); }"
    )
    modal_text = modal.inner_text()
    assert "NPR" in modal_text
    assert re.search(r"chráněn|rezervac|zákaz|AOPK", modal_text, re.I)

    modal.locator("button[data-action='close-modals']").first.click()
    expect(modal).to_be_hidden()

    chlum_modal = _open_site_from_database(page, "Chlum - Sever")
    page.wait_for_function(
        "() => !document.querySelector('#weather-badge')?.textContent.includes('Zjišťuji')"
    )
    chlum_text = chlum_modal.inner_text()
    assert "Čertova stěna-Luč" not in chlum_text
    assert not re.search(r"\bNPR\b|\bNPP\b|rezervace AOPK", chlum_text)


@test_case(
    area=AREA,
    tier=1,
    items=(5, 6),
    description="Katastr (z>=17) and LPIS (z>=15) overlays gate tile requests by zoom level without pre-zoom HTML errors.",
)
def test_t1_a1_katastr_and_lpis_zoom_gated_overlays(session: TestSession) -> None:
    page = _open_map(session)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()

    katastr_cb = sheet.get_by_role("checkbox", name=re.compile(r"Katastr", re.I))
    lpis_cb = sheet.get_by_role("checkbox", name=re.compile(r"LPIS|půdn", re.I))
    katastr_cb.check()
    lpis_cb.check()
    _close_layer_sheet_if_open(page)

    page.wait_for_timeout(350)
    assert session.router.count_urls_matching("local-km-wmts-google") == 0
    assert session.router.count_urls_matching("services.cuzk.gov.cz") == 0
    assert session.router.count_urls_matching("mze.gov.cz") == 0

    modal = _open_site_from_database(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('mze.gov.cz') && img.complete && img.naturalWidth > 0)"
    )
    assert session.router.count_urls_matching("mze.gov.cz") > 0

    page.locator("#map").focus()
    page.keyboard.press("+")
    page.wait_for_timeout(200)
    page.keyboard.press("+")

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('services.cuzk.gov.cz') && img.complete && img.naturalWidth > 0)"
    )
    assert session.router.count_urls_matching("services.cuzk.gov.cz") > 0


@test_case(
    area=AREA,
    tier=1,
    items=(6,),
    description="Layer Sheet base layer and overlay selections persist across full page reload via localStorage.",
)
def test_t1_a1_layer_sheet_persistence_across_reload(session: TestSession) -> None:
    page = _open_map(session)

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()

    sheet.get_by_role("radio", name=re.compile(r"Ortofoto", re.I)).check()
    sheet.get_by_role("checkbox", name=re.compile(r"Geologi", re.I)).check()
    sheet.get_by_role("checkbox", name=re.compile(r"Chráněn|AOPK", re.I)).check()
    _close_layer_sheet_if_open(page)

    prefs_before = session.read_local_storage("vltavinMapPrefs_v1")
    assert isinstance(prefs_before, dict), f"Expected vltavinMapPrefs_v1 dict, got {prefs_before}"

    session.router.matched_requests.clear()
    page.reload(wait_until="networkidle")
    session.dismiss_startup_if_open()
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map.leaflet-container")).to_be_visible()

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('ORTOFOTO_WM') && img.complete && img.naturalWidth > 0)"
    )
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('mapy.geology.cz') && img.complete && img.naturalWidth > 0)"
    )
    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => img.src.includes('gis.nature.cz') && img.complete && img.naturalWidth > 0)"
    )

    locators.layer_sheet_button(page).click()
    sheet = locators.layer_sheet_modal(page)
    expect(sheet).to_be_visible()
    expect(sheet.get_by_role("radio", name=re.compile(r"Ortofoto", re.I))).to_be_checked()
    expect(sheet.get_by_role("checkbox", name=re.compile(r"Geologi", re.I))).to_be_checked()
    expect(sheet.get_by_role("checkbox", name=re.compile(r"Chráněn|AOPK", re.I))).to_be_checked()


@test_case(
    area=AREA,
    tier=1,
    items=(7,),
    description="South Bohemia markers collapse into numeric clusters at z<13 and expand into individual site markers at z>=13.",
)
def test_t1_a1_marker_clustering_zoom_collapse_and_expand(session: TestSession) -> None:
    page = _open_map(session)

    page.wait_for_function(
        "() => document.querySelectorAll('#map .leaflet-marker-icon, #map .marker-cluster, #map [data-cluster]').length > 0"
    )

    cluster_info = page.evaluate(
        """() => {
            const clusters = [...document.querySelectorAll('#map .marker-cluster, #map [data-cluster], #map .leaflet-marker-icon')];
            const numeric = clusters
                .map(el => (el.textContent || '').trim())
                .filter(txt => /^\\d+$/.test(txt))
                .map(txt => parseInt(txt, 10))
                .filter(n => n >= 2);
            const pathMarkers = document.querySelectorAll('#map svg path.leaflet-interactive').length;
            return { clusterCounts: numeric, totalIcons: clusters.length, pathMarkers };
        }"""
    )
    assert len(cluster_info["clusterCounts"]) >= 1, f"Expected numeric cluster badges at z=9: {cluster_info}"
    assert max(cluster_info["clusterCounts"]) >= 5, f"Expected South Bohemia cluster >= 5 sites: {cluster_info}"
    assert cluster_info["pathMarkers"] < 150, f"Markers should be collapsed into clusters at z=9: {cluster_info}"

    cluster_el = page.locator("#map .marker-cluster, #map [data-cluster], #map .leaflet-marker-icon").first
    cluster_el.click()

    page.locator("#map").focus()
    for _ in range(5):
        page.keyboard.press("+")
        page.wait_for_timeout(120)

    page.wait_for_function(
        "() => [...document.querySelectorAll('#map img.leaflet-tile')]"
        ".some(img => /\\/(1[3-9]|20)\\//.test(img.src))"
    )
    page.wait_for_function(
        "() => document.querySelectorAll('#map .marker-cluster, #map [data-cluster]').length === 0 "
        "|| document.querySelectorAll('#map svg path.leaflet-interactive').length > 0"
    )

    modal = _open_site_from_database(page, "Chlum - Sever")
    modal.locator("#btn-site-to-map").click()
    page.wait_for_timeout(350)
    assert page.locator("#map .marker-cluster, #map [data-cluster]").count() == 0
    assert page.locator("#map svg path.leaflet-interactive").count() >= 1

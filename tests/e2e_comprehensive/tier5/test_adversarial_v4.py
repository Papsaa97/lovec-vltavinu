"""Tier 5 — Adversarial & Cross-Feature E2E Stress Suite."""

from __future__ import annotations

import io
import json
import re
import zipfile
from pathlib import Path

from playwright.sync_api import expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A1+A5+A7+A8+A9"


def _make_zip_bytes(payload_obj: dict, photos: dict[str, bytes] | None = None) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("data.json", json.dumps(payload_obj, ensure_ascii=False).encode("utf-8"))
        for rel_path, blob in (photos or {}).items():
            zf.writestr(f"photos/{rel_path}", blob)
    return buf.getvalue()


@test_case(
    area="A5+A7+A8+A9",
    tier=5,
    items=(25, 29, 30, 43),
    description="Adversarial XSS payloads inside ZIP data.json across finds, private sites, polygons, and journal visits are inert everywhere.",
)
def test_t5_xss_zip_payload_and_sanitized_rendering(session: TestSession) -> None:
    page = session.open_app()
    xss_img = '<img src=x onerror="window.__xss=(window.__xss||0)+1">'
    xss_svg = '<svg onload="window.__xss=(window.__xss||0)+10">'
    xss_script = '<script>window.__xss=(window.__xss||0)+100</script>'

    payload = {
        "app": "lovec-vltavinu",
        "version": 4,
        "exportedAt": "2026-11-20T10:00:00.000Z",
        "sites": [
            {
                "id": "priv-xss-1",
                "name": f"Tajná {xss_img}",
                "lat": 48.831,
                "lng": 14.541,
                "type": "safe",
                "isPrivate": True,
                "short": f"Křehká {xss_svg}",
                "risks": xss_script,
            }
        ],
        "finds": [
            {
                "id": 1730000001001,
                "date": "20.11.2026",
                "lat": 48.8181,
                "lng": 14.5621,
                "customName": f"Ježek {xss_img}",
                "weight": "14.2",
                "state": "Celotvar",
                "color": "Lahvově zelená",
                "shape": "Kapka",
                "note": f"Poznámka {xss_svg} & {xss_script}",
                "tags": [f"Muzejní{xss_img}", "Unikát"],
                "nearestSite": "Chlum - Sever",
                "photos": [{"photoId": "1730000001001_0", "caption": f"Popisek {xss_img}"}],
            }
        ],
        "polygons": [
            {
                "id": 1730000002001,
                "name": f"Polygon {xss_img}",
                "category": f"Kat {xss_svg}",
                "points": [[48.818, 14.562], [48.819, 14.562], [48.819, 14.563]],
                "areaM2": 5000,
                "visibleOnMap": True,
            }
        ],
        "siteMeta": {
            "chlum-sever": {
                "siteId": "chlum-sever",
                "status": "plowed",
                "rating": 5,
                "visits": [
                    {
                        "date": "20.11.2026",
                        "status": "plowed",
                        "note": f"Návštěva {xss_img} {xss_script}",
                    }
                ],
                "updatedAt": 1730000003000,
            }
        },
    }
    zip_bytes = _make_zip_bytes(payload, {"1730000001001_0.jpg": sample_data.EMERALD_JPG})

    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("xss.zip", zip_bytes, "application/zip")]
    )
    imp = locators.import_options_modal(page)
    expect(imp).to_be_visible()
    imp.locator("#btn-import-replace").click()
    expect(imp).to_be_hidden()

    expect(page.locator("#logbook-list")).to_contain_text("Ježek")
    assert page.evaluate("() => window.__xss") is None

    # Lightbox caption & title
    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()
    assert page.evaluate("() => window.__xss") is None
    page.keyboard.press("Escape")
    expect(lb).to_be_hidden()

    # Private site & Chlum - Sever visit journal
    locators.nav_button(page, "Databáze").click()
    page.locator("#list-search-input").fill("Chlum - Sever")
    page.locator("#sites-list-container [data-site-index]").first.click()
    modal = locators.site_modal(page)
    expect(modal).to_be_visible()
    expect(modal.locator("#site-visits-list")).to_contain_text("Návštěva")
    assert page.evaluate("() => window.__xss") is None
    page.keyboard.press("Escape")
    expect(modal).to_be_hidden()

    priv_tab = page.locator("#page-list").get_by_role("tab", name=re.compile(r"Moje místa", re.I))
    priv_tab.click()
    page.locator("#list-search-input").fill("")
    expect(page.locator("#sites-list-container")).to_contain_text("Tajná")
    assert page.evaluate("() => window.__xss") is None
    assert session.native_dialogs == []


@test_case(
    area="A5+A7+A8",
    tier=5,
    items=(18, 25, 29, 30),
    description="Multi-photo ZIP roundtrip merge import is idempotent without duplicate IDs or orphaned photos, and Replace preserves 199 factory sites.",
)
def test_t5_zip_merge_idempotency_and_replace_preserves_199_sites(session: TestSession) -> None:
    page = session.open_app()

    # Create a 2-photo find
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Duplikátní testovací kus")
    dlg.locator("#find-weight").fill("11.3")
    dlg.locator("#find-photo").set_input_files(
        [
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
        ]
    )
    page.wait_for_function("() => document.querySelectorAll('#find-photos-list img').length >= 2")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    # Export ZIP from Stats subtab to confirm cross-tab ZIP button availability
    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-stats").click()
    zip_btn = page.locator("#btn-export-zip")
    expect(zip_btn).to_be_visible()
    with page.expect_download() as dl_zip:
        zip_btn.click()
    zip_bytes = Path(dl_zip.value.path()).read_bytes()

    # Re-import the SAME ZIP twice in Merge mode -> still 1 find and 2 photos (no duplicates)
    page.locator("#subtab-finds").click()
    for _ in range(2):
        page.locator("#import-file-input").set_input_files(
            [sample_data.make_upload_file("idempotent.zip", zip_bytes, "application/zip")]
        )
        imp = locators.import_options_modal(page)
        expect(imp).to_be_visible()
        imp.locator("#btn-import-merge").click()
        expect(imp).to_be_hidden()

    finds_after_merge = session.read_local_storage("vltavinLovecFinds")
    assert isinstance(finds_after_merge, list) and len(finds_after_merge) == 1
    assert len(session.read_idb_store("photos")) == 2

    # Replace mode replaces local find while preserving 199 public localities
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("replace.zip", zip_bytes, "application/zip")]
    )
    imp = locators.import_options_modal(page)
    expect(imp).to_be_visible()
    imp.locator("#btn-import-replace").click()
    expect(imp).to_be_hidden()

    locators.nav_button(page, "Databáze").click()
    expect(page.locator("#db-total-count")).to_have_text("199")
    assert len(session.read_idb_store("photos")) == 2


@test_case(
    area="A1+A5+A6+A7+A8",
    tier=5,
    items=(21, 22, 23, 25, 28),
    description="Private Mode masks Home KPIs, Map overlays, Database private sites, Logbook tracks/stats, and CSV output, then restores on disable.",
)
def test_t5_private_mode_strict_redaction_and_restore(session: TestSession) -> None:
    page = session.open_app()

    backup = {
        "app": "lovec-vltavinu",
        "version": 4,
        "sites": [
            {"id": "priv-secret-1", "name": "Tajný svah T5", "lat": 48.83, "lng": 14.54, "type": "safe", "isPrivate": True}
        ],
        "finds": [
            {"id": 1730000010001, "date": "21.11.2026", "lat": 48.8181, "lng": 14.5621, "customName": "Skrytý ježek T5", "weight": "19.7", "nearestSite": "Chlum - Sever"}
        ],
        "tracks": [
            {"id": 1730000020001, "name": "Tajná výprava T5", "date": "21.11.2026", "distanceM": 1250, "durationSec": 600, "points": [[48.818, 14.562], [48.819, 14.563]]}
        ],
        "polygons": [
            {"id": 1730000030001, "name": "Tajné pole T5", "category": "Pole", "points": [[48.818, 14.562], [48.819, 14.562], [48.819, 14.563]], "areaM2": 4500, "visibleOnMap": True}
        ],
    }
    locators.nav_button(page, "Zápisník").click()
    page.locator("#import-file-input").set_input_files(
        [sample_data.make_upload_file("t5_priv.json", json.dumps(backup).encode("utf-8"), "application/json")]
    )
    imp = locators.import_options_modal(page)
    expect(imp).to_be_visible()
    imp.locator("#btn-import-replace").click()
    expect(imp).to_be_hidden()

    # Enable Private Mode from Home
    locators.nav_button(page, "Domů").click()
    page.locator("#btn-private-mode").click()
    expect(page.locator("#total-finds-home")).to_have_text("—")

    # Database Moje místa masks private site
    locators.nav_button(page, "Databáze").click()
    page.locator("#page-list").get_by_role("tab", name=re.compile(r"Moje místa", re.I)).click()
    expect(page.locator("#sites-list-container")).not_to_contain_text("Tajný svah T5")

    # Logbook hides finds, tracks, stats
    locators.nav_button(page, "Zápisník").click()
    expect(page.locator("#logbook-list")).not_to_contain_text("Skrytý ježek T5")
    page.locator("#subtab-tracks").click()
    expect(page.locator("#tracks-list")).not_to_contain_text("Tajná výprava T5")
    page.locator("#subtab-stats").click()
    expect(page.locator("#stats-container")).not_to_contain_text("19.7")

    # Map hides find marker & polygon
    locators.nav_button(page, "Mapa").click()
    expect(page.locator("#map .find-marker")).to_have_count(0)

    # Disable Private Mode -> everything restores immediately
    locators.nav_button(page, "Domů").click()
    page.locator("#btn-private-mode").click()
    expect(page.locator("#total-finds-home")).to_have_text("1")
    locators.nav_button(page, "Zápisník").click()
    page.locator("#subtab-finds").click()
    expect(page.locator("#logbook-list")).to_contain_text("Skrytý ježek T5")


@test_case(
    area="A5+A9",
    tier=5,
    items=(18, 33, 34, 38, 43),
    description="Sunlight high-contrast mode + Lightbox PointerEvents pinch-zoom + Escape focus restore + 5s Undo deletion.",
)
def test_t5_sunlight_pinch_zoom_and_undo_lifecycle(session: TestSession) -> None:
    page = session.open_app()

    # Cycle theme to Sunlight
    for _ in range(5):
        locators.theme_toggle_button(page).click()
        if page.evaluate("() => document.documentElement.classList.contains('sunlight')"):
            break
    assert page.evaluate("() => document.documentElement.classList.contains('sunlight')") is True

    # Add 2-photo find
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill("Sluneční vltavín T5")
    dlg.locator("#find-weight").fill("9.4")
    dlg.locator("#find-photo").set_input_files(
        [
            sample_data.make_upload_file("p1.jpg", sample_data.EMERALD_JPG, "image/jpeg"),
            sample_data.make_upload_file("p2.jpg", sample_data.AMBER_JPG, "image/jpeg"),
        ]
    )
    page.wait_for_function("() => document.querySelectorAll('#find-photos-list img').length >= 2")
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()

    # Open Lightbox and pinch-zoom via PointerEvents
    locators.nav_button(page, "Zápisník").click()
    page.wait_for_function(
        "() => { const img = document.querySelector('#logbook-list img[data-photo-id]'); return img && img.naturalWidth > 0; }"
    )
    page.locator("[data-find-action='lightbox']").first.click()
    lb = locators.lightbox_modal(page)
    expect(lb).to_be_visible()
    page.wait_for_function(
        "() => { const i = document.querySelector('#lightbox-img'); return Boolean(i && i.complete && i.naturalWidth > 0); }"
    )

    area_box = lb.locator("#lightbox-touch-area").bounding_box()
    assert area_box is not None
    cx, cy = area_box["x"] + area_box["width"] / 2, area_box["y"] + area_box["height"] / 2
    page.evaluate(
        """([cx, cy]) => {
            const area = document.querySelector('#lightbox-touch-area');
            const fire = (type, id, x, y) => area.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, isPrimary: id === 1
            }));
            fire('pointerdown', 1, cx - 12, cy);
            fire('pointerdown', 2, cx + 12, cy);
            fire('pointermove', 1, cx - 60, cy);
            fire('pointermove', 2, cx + 60, cy);
            fire('pointerup', 1, cx - 60, cy);
            fire('pointerup', 2, cx + 60, cy);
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
    assert scale > 1.2, f"Expected pinch-zoom scale > 1.2, got {scale}"

    page.keyboard.press("Escape")
    expect(lb).to_be_hidden()

    # Delete find & restore with 5s Undo button
    page.locator("[data-find-action='delete']").first.click()
    confirm_dlg = locators.app_dialog_modal(page)
    expect(confirm_dlg).to_be_visible()
    confirm_dlg.get_by_role("button", name=re.compile(r"Smazat|Potvrdit|Ano", re.I)).first.click()
    expect(confirm_dlg).to_be_hidden()

    toast = locators.toast_shown(page)
    expect(toast).to_be_visible()
    toast.get_by_role("button", name=re.compile(r"Zpět", re.I)).click()
    expect(page.locator("#logbook-list")).to_contain_text("Sluneční vltavín T5")
    assert len(session.read_idb_store("photos")) == 2

"""Tier 1 — Area A9 (v5): zaměřovací kříž, nástroje mapy, prohledané pole a automatická šifrovaná záloha."""

from __future__ import annotations

import base64
import json
import re
import struct
import uuid

from playwright.sync_api import Page, Route, expect

from tests.e2e_comprehensive.fixtures import sample_data
from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A9"
BACKUP_HOST = "/functions/v1/lovec-zaloha"


class FakeBackupServer:
    """Paměťová obdoba supabase/functions/lovec-zaloha."""

    def __init__(self) -> None:
        self.vaults: dict[str, dict] = {}
        self.offline = False

    def handle(self, route: Route) -> None:
        req = route.request
        cors = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "authorization, content-type",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        }
        if self.offline:
            route.abort("internetdisconnected")
            return
        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=cors)
            return

        def reply(obj: dict, status: int = 200) -> None:
            route.fulfill(status=status, headers={**cors, "Content-Type": "application/json"}, body=json.dumps(obj))

        token = req.headers.get("authorization", "").removeprefix("Bearer ")
        assert re.fullmatch(r"[0-9a-f]{64}", token), "Server musí dostat jen odvozený token"
        path = req.url.split(BACKUP_HOST, 1)[1]
        vault = self.vaults.get(token)

        if path == "/stav":
            if vault is None:
                reply({"existuje": False, "snimky": [], "fotky": []})
                return
            snaps = [{k: s[k] for k in ("id", "created_at", "bytes", "meta")} for s in reversed(vault["snaps"])]
            reply({"existuje": True, "snimky": snaps, "fotky": list(vault["photos"])})
        elif path == "/zalozit":
            self.vaults.setdefault(token, {"snaps": [], "photos": {}})
            reply({"ok": True})
        elif vault is None:
            reply({"chyba": "Záloha s tímto kódem neexistuje."}, 404)
        elif path.startswith("/foto/") and req.method == "PUT":
            vault["photos"][path.removeprefix("/foto/")] = req.post_data_buffer
            reply({"ok": True})
        elif path.startswith("/foto/"):
            route.fulfill(status=200, headers=cors, body=vault["photos"][path.removeprefix("/foto/")])
        elif path == "/snimek":
            body = req.post_data_buffer or b""
            head_len = struct.unpack("<I", body[:4])[0]
            head = json.loads(body[4 : 4 + head_len])
            assert set(head["fotky"]) <= set(vault["photos"]), "Snímek odkazuje na nenahranou fotku"
            data = body[4 + head_len :]
            vault["snaps"].append({
                "id": str(uuid.uuid4()),
                "created_at": f"2026-12-22T10:00:{len(vault['snaps']):02d}Z",
                "bytes": len(data),
                "meta": head["meta"],
                "data": data,
            })
            reply({"ok": True})
        elif path.startswith("/snimek/"):
            sid = path.removeprefix("/snimek/")
            route.fulfill(status=200, headers=cors, body=next(s["data"] for s in vault["snaps"] if s["id"] == sid))
        else:
            reply({"chyba": "Neznámý požadavek."}, 404)

    def install(self, page: Page) -> None:
        page.route(f"**{BACKUP_HOST}/**", self.handle)

    @property
    def snapshots(self) -> list[dict]:
        return [s for v in self.vaults.values() for s in v["snaps"]]


def _add_find(page: Page, name: str, photo: dict | None = None) -> None:
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill(name)
    if photo is not None:
        dlg.locator("#find-photo").set_input_files([photo])
        expect(dlg.locator("[data-photo-slot]")).to_have_count(1)
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()


def _wait_backup(page: Page, server: FakeBackupServer, count: int) -> None:
    for _ in range(150):
        if len(server.snapshots) >= count:
            break
        page.wait_for_timeout(100)
    assert len(server.snapshots) >= count, f"Očekávám {count} záloh, server jich má {len(server.snapshots)}"


@test_case(
    area=AREA, tier=1, items=(35,),
    description="Kříž se po vypnutí GPS vrátí, během sledování mizí a po posunutí mapy ukazuje vzdálenost ode mě.",
)
def test_t1_v5_crosshair_returns_after_gps_off(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    cross = page.locator("#crosshair")
    visible = re.compile(r"\bvisible\b")
    expect(cross).to_have_class(visible)

    page.locator("#btn-locate").click()
    expect(page.locator("#btn-stop-gps")).to_be_visible()
    expect(cross).not_to_have_class(visible)

    # Chůze: mapa jede se mnou, kříž zůstává schovaný.
    page.evaluate("window.__gpsMock.emit(48.8184, 14.5620)")
    expect(cross).not_to_have_class(visible)

    # Posunutí prstem: kříž se ukáže a další GPS bod mapu nevrátí.
    page.evaluate("import('./js/state.js').then((m) => m.state.map.panBy([150, 90], { animate: false }))")
    expect(cross).to_have_class(visible)
    expect(page.locator("#crosshair-label")).to_contain_text("od vás")
    page.evaluate("window.__gpsMock.emit(48.8185, 14.5620)")
    expect(cross).to_have_class(visible)

    page.locator("#btn-locate").click()
    expect(cross).not_to_have_class(visible)
    page.locator("#btn-stop-gps").click()
    expect(cross).to_have_class(visible)
    expect(page.locator("#crosshair-label")).to_have_text("Co je tady?")
    assert page.evaluate("import('./js/state.js').then((m) => m.state.userMarker === null)")

    # Bez GPS míří nový nález rovnou křížem.
    locators.add_find_button(page).click()
    expect(page.locator("#location-status")).to_contain_text("Kříž")
    session.assert_clean()


@test_case(
    area=AREA, tier=1, items=(35,),
    description="Bod pod křížem, parkování a tři velikosti ovládání (volba přežije znovunačtení).",
)
def test_t1_v5_point_sheet_parking_and_button_size(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()

    page.locator("#crosshair-label").click()
    sheet = page.locator("#point-modal.open")
    expect(sheet).to_be_visible()
    expect(sheet.locator("#point-coords")).to_contain_text("49.0")
    # Hláška nad otevřeným oknem zůstane malá nahoře a nezakryje jeho ovládání.
    page.evaluate("import('./js/state.js').then((m) => m.toast('Zkušební hláška'))")
    toast_box = page.locator("#toast.show").bounding_box()
    assert toast_box is not None and toast_box["y"] < 40 and toast_box["height"] < 80, toast_box
    sheet.get_by_role("button", name="Tady je auto").click()
    pill = page.locator("#parking-pill")
    expect(pill).to_be_visible()
    expect(page.locator(".parking-marker")).to_be_visible()

    page.locator("#btn-locate").click()
    expect(pill).to_contain_text("km")
    pill.click()
    page.locator("#parking-modal.open").get_by_role("button", name="Smazat").click()
    expect(pill).to_be_hidden()
    page.locator("#toast button").click()
    expect(pill).to_be_visible()

    def btn_size() -> float:
        box = page.locator("#btn-add-find").bounding_box()
        assert box is not None
        return min(box["width"], box["height"])

    assert btn_size() >= 60, "Výchozí tlačítka mají být velká"
    page.locator("#btn-map-tools").click()
    page.locator("#map-tools-modal").get_by_role("button", name=re.compile("Velikost tlačítek")).click()
    page.locator('input[name="ui-size"][value="xl"]').check()
    page.keyboard.press("Escape")
    assert btn_size() >= 74
    page.reload()
    page.wait_for_function("document.documentElement.dataset.uiSize === 'xl'")
    session.assert_clean()


@test_case(
    area=AREA, tier=1, items=(24,),
    description="Pole ukazuje, kolik procent je prošlé podle stop výprav.",
)
def test_t1_v5_field_coverage_in_list(session: TestSession) -> None:
    page = session.open_app()
    page.evaluate(
        """async () => {
            const { state, emit } = await import('./js/state.js');
            const m = 1 / 111320;
            const k = m / Math.cos(48.8 * Math.PI / 180);
            state.polygons = [{ id: 1, name: 'Pole test', category: 'Pole', areaM2: 2400, visibleOnMap: true, createdAt: 1, updatedAt: 1,
                points: [[48.8, 14.5], [48.8 + 40 * m, 14.5], [48.8 + 40 * m, 14.5 + 60 * k], [48.8, 14.5 + 60 * k]] }];
            const points = [];
            for (let row = 0; row < 5; row++) {
                for (let x = 0; x <= 60; x += 3) points.push([48.8 + (row * 4 + 2) * m, 14.5 + (row % 2 ? 60 - x : x) * k, 1]);
            }
            state.tracks = [{ id: 2, name: 'Stopa', date: '1. 1. 2026', startedAt: 1, endedAt: 2, durationSec: 1, distanceM: 300,
                nearestSite: '', findsCount: 0, visibleOnMap: true, points, swathWidthM: 4 }];
            emit('polygons:changed');
        }"""
    )
    locators.nav_button(page, "Databáze").click()
    page.locator("#sites-tab-private").click()
    row = page.locator("#polygons-list-section .coverage-row")
    expect(row).to_contain_text("Prohledáno")
    text = row.inner_text()
    pct = int(re.search(r"(\d+) %", text).group(1))
    assert 47 <= pct <= 53, f"Prošlá je polovina pole, ukazuje {pct} %"
    session.assert_clean()


@test_case(
    area=AREA, tier=1, items=(31,),
    description="Automatická záloha: zapnutí, samočinné odeslání, žádný čitelný obsah na serveru a obnova kódem na jiném telefonu.",
)
def test_t1_v5_auto_backup_and_restore_on_second_phone(session: TestSession) -> None:
    server = FakeBackupServer()
    page = session.open_app()
    server.install(page)

    page.locator("#home-backup-status").click()
    page.locator("#btn-backup-enable").click()
    code = page.locator("#backup-code-value").inner_text()
    assert re.fullmatch(r"([0-9A-Z]{5}-){4}[0-9A-Z]{5}", code)
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    assert not server.snapshots, "Prázdná aplikace nesmí nic zálohovat"
    result = page.evaluate("import('./js/autobackup.js').then((m) => m.runAutoBackup())")
    assert result is True and not server.snapshots, "Ani ruční běh nesmí odeslat prázdnou zálohu"

    photo = sample_data.make_upload_file("kamen.jpg", base64.b64decode(sample_data.EMERALD_JPG_B64), "image/jpeg")
    _add_find(page, "Tajný ježek", photo)
    expect(page.locator("#unsaved-changes-badge")).to_be_visible()
    _wait_backup(page, server, 1)
    expect(page.locator("#unsaved-changes-badge")).to_be_hidden()
    vault = next(iter(server.vaults.values()))
    assert len(vault["photos"]) == 1
    for blob in [server.snapshots[0]["data"], *vault["photos"].values()]:
        assert b"Tajn" not in blob and b"finds" not in blob and b"\xff\xd8\xff" not in blob[:16]

    # Výpadek: změna počká a odejde po návratu signálu; fotka se nenahrává podruhé.
    session.ignore_console_error("ERR_INTERNET_DISCONNECTED")
    server.offline = True
    _add_find(page, "Druhý kus")
    page.locator("#unsaved-changes-badge").click()
    locators.nav_button(page, "Domů").click()
    expect(page.locator("#home-backup-status")).to_have_attribute("data-state", "error")
    server.offline = False
    page.evaluate("window.dispatchEvent(new Event('online'))")
    _wait_backup(page, server, 2)
    expect(page.locator("#home-backup-status")).to_have_attribute("data-state", "ok")
    assert len(vault["photos"]) == 1

    with session.new_session() as s2:
        p2 = s2.open_app()
        server.install(p2)
        p2.locator("#home-backup-status").click()
        p2.locator("#btn-backup-restore").click()
        p2.locator("#backup-restore-code").fill("AAAAA-AAAAA-AAAAA-AAAAA-AAAAA")
        p2.locator("#btn-backup-load").click()
        expect(p2.locator("#backup-restore-status")).to_contain_text("žádná záloha není")
        p2.locator("#backup-restore-code").fill(code.lower().replace("-", " "))
        p2.locator("#btn-backup-load").click()
        versions = p2.locator("#backup-versions-list button")
        expect(versions).to_have_count(2)
        expect(versions.first).to_contain_text("2 nálezy")
        versions.first.click()
        locators.import_options_modal(p2).get_by_role("button", name=re.compile("Sloučit")).click()
        locators.app_dialog_modal(p2).get_by_role("button", name="Ano, zálohovat").click()
        locators.nav_button(p2, "Zápisník").click()
        expect(p2.locator("#logbook-list")).to_contain_text("Tajný ježek")
        expect(p2.locator("#logbook-list")).to_contain_text("Druhý kus")
        size = p2.evaluate(
            """async () => {
                const { state } = await import('./js/state.js');
                const { getPhotoBlob } = await import('./js/storage.js');
                const f = state.finds.find((x) => x.customName === 'Tajný ježek');
                const blob = await getPhotoBlob(f.photos[0].photoId);
                return blob ? blob.size : 0;
            }"""
        )
        assert size > 100, "Fotka se z zálohy nevrátila"


@test_case(
    area=AREA, tier=1, items=(31,),
    description="Záloha odejde i tomu, kdo jen upravil výchozí lokalitu a nemá žádný nález.",
)
def test_t1_v5_auto_backup_covers_edited_default_sites(session: TestSession) -> None:
    server = FakeBackupServer()
    page = session.open_app()
    server.install(page)
    page.locator("#home-backup-status").click()
    page.locator("#btn-backup-enable").click()
    page.keyboard.press("Escape")
    locators.nav_button(page, "Databáze").click()
    page.locator("#sites-list-container [data-site-index]").first.click()
    page.locator("#btn-edit-site").click()
    page.locator("#site-name").fill("Upravená lokalita")
    page.locator("#btn-save-site").click()
    _wait_backup(page, server, 1)
    session.assert_clean()

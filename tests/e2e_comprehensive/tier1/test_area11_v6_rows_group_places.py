"""Tier 1 — Area A10 (v6): řádky, souhlas, rychlá fotka, moje místa, společná výprava a první kroky."""

from __future__ import annotations

import base64
import hashlib
import json
import math
import re
import struct
from pathlib import Path

from playwright.sync_api import Page, Route, expect

from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A10"
GROUP_HOST = "/functions/v1/lovec-vyprava"
LAT0, LNG0 = 48.8500, 14.4500
M = 1 / 111320
K = M / math.cos(math.radians(LAT0))


def _at(x: float, y: float) -> list[float]:
    """Bod x metrů na východ a y metrů na sever od rohu pole."""
    return [LAT0 + y * M, LNG0 + x * K]


FIELD = {
    "id": 1700000000001, "name": "Za Chlumem", "category": "Oblíbené pole", "areaM2": 3600, "visibleOnMap": True,
    "points": [_at(0, 0), _at(120, 0), _at(120, 30), _at(0, 30)], "createdAt": 1700000000001, "updatedAt": 1700000000001,
}


def _with_field(session: TestSession, field: dict = FIELD) -> Page:
    page = session.open_app()
    page.evaluate("(p) => import('./js/storage.js').then((m) => m.savePolygonRecord(p))", field)
    return session.open_app()


def _open_field(page: Page) -> None:
    locators.nav_button(page, "Databáze").click()
    page.locator("[data-sites-tab='private']").click()
    page.locator("[data-polygon-action='detail']").first.click()
    expect(page.locator("#field-modal")).to_be_visible()


def _polygon(page: Page) -> dict:
    return page.evaluate("import('./js/storage.js').then((m) => m.getAllPolygons()).then((p) => p[0])")


@test_case(
    area=AREA, tier=1, items=(24,),
    description="Detail pole uloží stav a souhlas majitele, štítek souhlasu je vidět v seznamu i po novém načtení.",
)
def test_t1_v6_field_sheet_saves_consent_and_status(session: TestSession) -> None:
    page = _with_field(session)
    _open_field(page)
    expect(page.locator("#field-consent-badge")).to_have_text("Souhlas nezapsaný")
    page.locator("#field-consent-granted").check()
    page.locator("#field-consent-owner").fill("Jan <b>Novák</b>")
    page.locator("#field-consent-until").fill("2020-05-01")
    page.locator("#field-status").select_option("zorano")
    page.locator("#field-name").fill("Horní pole")
    page.locator("#btn-field-save").click()
    expect(page.locator("#field-modal")).to_be_hidden()

    page = session.open_app()
    saved = _polygon(page)
    assert saved["fieldStatus"] == "zorano" and saved["name"] == "Horní pole"
    assert saved["consent"]["owner"] == "Jan <b>Novák</b>" and saved["consent"]["until"] == "2020-05-01"
    _open_field(page)
    expect(page.locator("#field-consent-badge")).to_have_attribute("data-state", "expired")
    expect(page.locator("#field-consent-owner")).to_have_value("Jan <b>Novák</b>")
    page.keyboard.press("Escape")
    expect(page.locator("#polygons-list-section")).to_contain_text("Souhlas prošel")
    session.assert_clean()


@test_case(
    area=AREA, tier=1, items=(9, 24),
    description="Navádění čísluje řádky od mé strany, radí směr, upozorní na vybočení, započítá hotový řádek a přežije pád appky.",
)
def test_t1_v6_row_guide_leads_warns_and_survives_restart(session: TestSession) -> None:
    session.context.add_init_script("window.__buzz = []; navigator.vibrate = (p) => { window.__buzz.push([].concat(p)); return true; };")
    page = _with_field(session)
    start = _at(1, 28.5)
    session.set_gps_default(start[0], start[1], 4)
    _open_field(page)
    page.locator("#field-row-spacing").select_option("4")
    expect(page.locator("#field-rows-estimate")).to_contain_text("8 řádků")
    page.locator("#btn-field-guide").click()

    hud = page.locator("#row-hud")
    expect(hud).to_be_visible()
    expect(page.locator("#track-hud")).to_be_visible()
    session.emit_gps(*start, 4)
    expect(page.locator("#row-hud-sub")).to_contain_text("Řádek 1 ·")

    def walk(xs: range, y: float) -> None:
        for x in xs:
            session.emit_gps(*_at(x, y), 4)

    # První řádek od severu leží na 29 m, jdu na východ: stočení na jih = musím doleva.
    walk(range(3, 60, 3), 29)
    expect(page.locator("#row-hud-main")).to_have_text("Držíte řádek")
    page.evaluate("window.__buzz = []")
    walk(range(60, 80, 3), 25.8)
    expect(page.locator("#row-hud-main")).to_contain_text("doleva")
    expect(hud).to_have_attribute("data-tone", "warn")
    assert page.evaluate("window.__buzz") == [[180]], "Vybočení má zavibrovat právě jednou"
    walk(range(80, 121, 3), 29)
    expect(page.locator("#row-hud-main")).to_have_text("Držíte řádek")
    expect(page.locator("#row-hud-sub")).to_contain_text("hotovo 0 z 8")
    # Vynechaný kus řádku se musí dojít, teprve pak je hotový.
    walk(range(90, 54, -3), 29)
    # Jdu na západ, druhý řádek leží o rozestup jižněji, tedy vlevo.
    expect(page.locator("#row-hud-sub")).to_have_text("Řádek 2 · hotovo 1 z 8 řádků")
    expect(page.locator("#row-hud-main")).to_have_text("4,0 m doleva")

    page = session.open_app()
    page.locator("#btn-recover-continue").click()
    expect(page.locator("#row-hud-sub")).to_contain_text("otovo 1 z 8")
    page.locator("#btn-row-guide-stop").click()
    expect(page.locator("#row-hud")).to_be_hidden()
    page.locator("#btn-track-finish").click()
    page.wait_for_function("import('./js/state.js').then((m) => m.state.tracks.length === 1)")
    assert page.evaluate("import('./js/state.js').then((m) => m.state.tracks[0].swathWidthM)") == 4
    session.assert_clean()


@test_case(
    area=AREA, tier=1, items=(11, 21),
    description="Vyfotit uloží nález s fotkou a polohou z okamžiku klepnutí; Zápisník ukáže, co zbývá doplnit.",
)
def test_t1_v6_quick_photo_saves_find_and_lists_drafts(session: TestSession) -> None:
    page = session.open_app()
    locators.nav_button(page, "Mapa").click()
    page.locator("#btn-locate").click()
    expect(page.locator("#btn-stop-gps")).to_be_visible()
    session.emit_gps(48.8501, 14.4502, 5)
    with page.expect_file_chooser() as chooser:
        page.locator("#btn-quick-photo").click()
    session.emit_gps(48.8590, 14.4590, 5)
    chooser.value.set_files(Path(__file__).parents[3] / "icons" / "icon-192.png")
    expect(page.locator("#toast")).to_contain_text("Nález s fotkou uložen")

    find = session.read_local_storage("vltavinLovecFinds")[0]
    assert find["needsDetails"] is True and find["hasPhoto"] is True and len(find["photos"]) == 1
    assert abs(find["lat"] - 48.8501) < 1e-6, "Platí poloha z klepnutí, ne z chvíle uložení"
    assert any(p.get("id") == find["photos"][0]["photoId"] for p in session.read_idb_store("photos"))

    locators.nav_button(page, "Zápisník").click()
    banner = page.locator("#finds-drafts")
    expect(banner).to_contain_text("1 nález čeká na doplnění")
    page.locator("#btn-finds-drafts").click()
    expect(page.locator("#btn-finds-drafts")).to_have_text("Zobrazit všechny")
    page.locator("#logbook-list [data-find-action='edit']").first.click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#find-weight").fill("5.2")
    dlg.locator("#btn-save-find").click()
    expect(banner).to_be_hidden()
    expect(page.locator("#logbook-list")).to_contain_text("5.2g")
    session.assert_clean()


@test_case(
    area=AREA, tier=1, items=(13, 24),
    description="Moje místa dnes řadí vlastní pole a vysvětlí proč; přesná poloha pole se do dotazu na počasí nedostane.",
)
def test_t1_v6_my_places_ranked_without_leaking_position(session: TestSession) -> None:
    page = session.open_app()
    expect(page.locator("#my-places-section")).to_be_hidden()
    ploughed = {**FIELD, "fieldStatus": "zorano"}
    corn = {**FIELD, "id": 1700000000002, "name": "Kukuřičné", "fieldStatus": "kukurice"}
    banned = {**FIELD, "id": 1700000000003, "name": "Rezervace", "category": "Přírodní rezervace / zákaz"}
    for f in (corn, banned, ploughed):
        page.evaluate("(p) => import('./js/storage.js').then((m) => m.savePolygonRecord(p))", f)
    urls: list[str] = []
    page.on("request", lambda r: urls.append(r.url) if "open-meteo" in r.url else None)
    page = session.open_app()
    cards = page.locator("#my-places-list .place-card")
    expect(cards).to_have_count(2)
    expect(cards.nth(0)).to_contain_text("Za Chlumem")
    expect(cards.nth(0)).to_contain_text("zorané")
    expect(cards.nth(1)).to_contain_text("kukuřice")
    assert any("latitude=48.8500&longitude=14.4500" in u for u in urls), f"Chybí dotaz na počasí mých míst: {urls}"
    exact = f"{(FIELD['points'][0][0] + FIELD['points'][2][0]) / 2:.4f}"
    assert not any(exact in u for u in urls), "Do dotazu na počasí smí jen zaokrouhlená poloha"
    cards.nth(0).click()
    expect(page.locator("#field-title")).to_have_text("Za Chlumem")
    session.assert_clean()


class FakeGroupServer:
    """Paměťová obdoba supabase/functions/lovec-vyprava."""

    def __init__(self) -> None:
        self.trips: dict[str, dict] = {}
        self.bodies: list[bytes] = []

    def handle(self, route: Route) -> None:
        req = route.request
        cors = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "authorization, content-type, x-clen",
            "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        }
        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=cors)
            return

        def reply(obj: dict, status: int = 200) -> None:
            route.fulfill(status=status, headers={**cors, "Content-Type": "application/json"}, body=json.dumps(obj))

        token = req.headers["authorization"].removeprefix("Bearer ")
        assert re.fullmatch(r"[0-9a-f]{64}", token), "Server smí dostat jen odvozený token"
        path, _, query = req.url.split(GROUP_HOST, 1)[1].partition("?")
        ends = "2099-01-01T10:00:00Z"
        if path == "/zalozit":
            self.trips[token] = {"ver": 0, "members": {}}
            reply({"konci": ends})
            return
        trip = self.trips.get(token)
        me = hashlib.sha256(req.headers["x-clen"].encode()).hexdigest()[:32]
        if path == "/ja" and req.method == "DELETE":
            if trip:
                trip["members"].pop(me, None)
            reply({"ok": True})
            return
        if trip is None:
            reply({"chyba": "Výprava s tímto kódem neběží."}, 404)
            return
        body = req.post_data_buffer or b""
        self.bodies.append(body)
        size = struct.unpack("<I", body[:4])[0]
        trip["ver"] += 1
        m = trip["members"].setdefault(me, {"track": None, "track_ver": 0})
        m["pos"], m["pos_ver"] = body[4 : 4 + size], trip["ver"]
        if body[4 + size :]:
            m["track"], m["track_ver"] = body[4 + size :], trip["ver"]
        since = int(query.removeprefix("od="))
        b64 = lambda data: base64.b64encode(data).decode()  # noqa: E731
        reply({
            "verze": trip["ver"], "konci": ends,
            "clenove": [
                {
                    "id": i, "stari": 1,
                    "poloha": b64(o["pos"]) if o["pos_ver"] > since else None,
                    "stopa": b64(o["track"]) if o["track"] and o["track_ver"] > since else None,
                }
                for i, o in trip["members"].items() if i != me
            ],
        })


def _sync(page: Page) -> None:
    """Místo čekání 15 s: appka posílá hned i po návratu na obrazovku."""
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(400)


@test_case(
    area=AREA, tier=1, items=(9, 24, 31),
    description="Dva telefony se na společné výpravě vidí, prohledané pole se sečte, server nevidí obsah a po odchodu poloha zmizí.",
)
def test_t1_v6_group_trip_two_phones(session: TestSession) -> None:
    server = FakeGroupServer()
    a = _with_field(session)
    a.route(f"**{GROUP_HOST}/**", server.handle)
    locators.nav_button(a, "Mapa").click()
    a.locator("#btn-map-tools").click()
    a.locator("#btn-group").click()
    a.locator("#btn-group-create").click()
    expect(a.locator("#group-note")).to_contain_text("Napište")
    a.locator("#group-name").fill("Michal")
    a.locator("#btn-group-create").click()
    expect(a.locator("#group-code")).to_have_text(re.compile(r"^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$"))
    code = a.locator("#group-code").inner_text()

    with session.new_session() as s2:
        s2.context.route(f"**{GROUP_HOST}/**", server.handle)
        # Pozvánka kód jen předvyplní, sama nic nesdílí.
        s2.open_app()
        b = s2.open_app(f"/#vyprava={code.replace('-', '')}")
        b.reload()
        b.evaluate("(c) => { location.hash = 'vyprava=' + c; }", code)
        expect(b.locator("#group-code-input")).to_have_value(code)
        assert len(next(iter(server.trips.values()))["members"]) == 1
        b.locator("#group-name").fill("<i>Lukáš</i>")
        b.locator("#btn-group-join").click()
        expect(b.locator("#group-members")).to_contain_text("Michal")
        b.keyboard.press("Escape")
        locators.nav_button(b, "Mapa").click()
        b.locator("#btn-track").click()
        for x in range(0, 121, 6):
            s2.emit_gps(*_at(x, 15), 4)
        _sync(b)

        # Stopa odchází nejvýš jednou za minutu; po prvním bodu proto až v dalším kole.
        b.clock.install()
        b.clock.run_for(61000)
        b.wait_for_timeout(500)
        _sync(a)
        a.keyboard.press("Escape")
        expect(a.locator("#group-pill-text")).to_have_text("Sdílím · 2")
        expect(a.locator(".group-marker")).to_have_text("<i>Lukáš</i>")
        pct = a.evaluate(
            "Promise.all([import('./js/polygons.js'), import('./js/state.js')])"
            ".then(([p, s]) => p.getPolygonCoveragePct(s.state.polygons[0]))"
        )
        assert pct >= 8, f"Co prošel druhý telefon, se má počítat i mně: {pct} %"

        # Soukromý režim schová i ostatní; to, že se sdílí, zůstává vidět.
        toggle = "document.getElementById('btn-private-mode').click()"
        a.evaluate(toggle)
        expect(a.locator(".group-marker")).to_have_count(0)
        expect(a.locator("#group-pill")).to_be_visible()
        a.evaluate(toggle)
        expect(a.locator(".group-marker")).to_have_count(1)

        for body in server.bodies:
            assert b"Michal" not in body and "Lukáš".encode() not in body and b"48.8" not in body

        a.locator("#group-pill").click()
        a.locator("#btn-group-leave").click()
        a.get_by_role("button", name="Uložit stopy").click()
        expect(a.locator("#group-pill")).to_be_hidden()
        tracks = a.evaluate("import('./js/state.js').then((m) => m.state.tracks.map((t) => [t.source, t.name]))")
        assert tracks == [["group", "Stopa: <i>Lukáš</i>"]]
        assert len(next(iter(server.trips.values()))["members"]) == 1, "Moje poloha má ze serveru zmizet"
        expect(a.locator("#total-tracks-home")).to_have_text("0m")
        s2.assert_clean()
    session.assert_clean()


@test_case(
    area=AREA, tier=1, items=(9,),
    description="Špatný kód výpravy nic nesdílí a řekne proč.",
)
def test_t1_v6_group_wrong_code(session: TestSession) -> None:
    server = FakeGroupServer()
    session.ignore_console_error("404")
    page = session.open_app()
    page.route(f"**{GROUP_HOST}/**", server.handle)
    locators.nav_button(page, "Mapa").click()
    page.locator("#btn-map-tools").click()
    page.locator("#btn-group").click()
    page.locator("#group-name").fill("Michal")
    page.locator("#group-code-input").fill("abc")
    page.locator("#btn-group-join").click()
    expect(page.locator("#group-note")).to_contain_text("12 znaků")
    page.locator("#group-code-input").fill("0000-0000-0000")
    page.locator("#btn-group-join").click()
    expect(page.locator("#group-note")).to_contain_text("neběží")
    expect(page.locator("#group-pill")).to_be_hidden()
    assert server.trips == {}


@test_case(
    area=AREA, tier=1, items=(33,),
    description="Nový uživatel vidí první kroky, splněné se odškrtnou a po skrytí se vrátí jen z nápovědy; zmizelá hláška nechytá klepnutí.",
)
def test_t1_v6_intro_steps_and_hidden_toast(session: TestSession) -> None:
    page = session.open_app()
    intro = page.locator("#intro-section")
    expect(intro).to_be_visible()
    page.locator("[data-action='intro-size']").click()
    expect(page.locator("#settings-modal")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("[data-action='intro-size']")).to_have_attribute("data-done", "true")
    page.locator("#btn-intro-close").click()
    expect(intro).to_be_hidden()
    page = session.open_app()
    expect(page.locator("#intro-section")).to_be_hidden()
    page.get_by_role("button", name=re.compile("Nápověda|příručka", re.I)).first.click()
    page.locator("#btn-intro-reopen").click()
    expect(page.locator("#intro-section")).to_be_visible()

    page.evaluate("import('./js/state.js').then((m) => m.toastWithAction('Test', 'Akce', () => {}, 50))")
    page.wait_for_timeout(500)
    expect(page.locator("#toast button")).to_be_hidden()
    session.assert_clean()

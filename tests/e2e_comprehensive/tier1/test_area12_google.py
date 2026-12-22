"""Tier 1 — Area A11: přihlášení přes Google a záloha na Disk (appka běží na své skutečné adrese, Google je falešný)."""

from __future__ import annotations

import base64
import hashlib
import json
import mimetypes
import re
from functools import partial
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import Page, Route, expect

from tests.e2e_comprehensive.helpers import locators
from tests.e2e_comprehensive.helpers.browser import TestSession, test_case

AREA = "A11"
ROOT = Path(__file__).parents[3]
APP = "https://lovec-vltavinu-ten.vercel.app/"
PAGES = "https://papsaa97.github.io/lovec-vltavinu/"
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*", "Access-Control-Expose-Headers": "Location"}


class FakeGoogle:
    def __init__(self) -> None:
        self.files: dict[str, dict] = {}
        self.challenges: dict[str, str] = {}
        self.valid = True
        self.enabled = True
        self.deny = False
        self.tokens = 0
        self.honour_owner_query = True

    def install(self, session: TestSession) -> None:
        ctx = session.context
        for base in (APP, PAGES):
            ctx.route(f"{base}**", partial(self.app, base))
        ctx.route("https://accounts.google.com/**", self.consent)
        ctx.route("https://www.googleapis.com/**", self.drive)

    def app(self, base: str, route: Route) -> None:
        path = urlsplit(route.request.url).path.removeprefix(urlsplit(base).path)
        if path == "api/google":
            self.server(route)
            return
        file = ROOT / (path or "index.html")
        if not file.is_file():
            route.fulfill(status=404)
            return
        route.fulfill(status=200, content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream", body=file.read_bytes())

    def consent(self, route: Route) -> None:
        q = {k: v[0] for k, v in parse_qs(urlsplit(route.request.url).query).items()}
        assert q["scope"].split() == ["openid", "email", "https://www.googleapis.com/auth/drive.file"]
        assert q["access_type"] == "offline" and q["code_challenge_method"] == "S256"
        code = f"kod/{len(self.challenges)}"
        self.challenges[code] = q["code_challenge"]
        answer = "error=access_denied" if self.deny else f"code={code.replace('/', '%2F')}"
        target = f"{q['redirect_uri']}?state={q['state']}&{answer}"
        route.fulfill(status=200, content_type="text/html", body=f"<script>location.replace({json.dumps(target)})</script>")

    def server(self, route: Route) -> None:
        def reply(obj: dict, status: int = 200) -> None:
            route.fulfill(status=status, headers=CORS, content_type="application/json", body=json.dumps(obj))

        if route.request.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS)
            return
        if route.request.method == "GET":
            reply({"klient": "klient.apps" if self.enabled else ""})
            return
        body = json.loads(route.request.post_data or "{}")
        if not self.valid:
            reply({"chyba": "Přihlášení ke Googlu už neplatí. Přihlaste se znovu."}, 401)
            return
        self.tokens += 1
        if body["akce"] == "prihlasit":
            digest = hashlib.sha256(body["overeni"].encode()).digest()
            assert base64.urlsafe_b64encode(digest).decode().rstrip("=") == self.challenges.pop(body["kod"]), "PKCE nesedí"
            reply({"pristup": "T", "plati": 3600, "pecet": "PECET", "email": "michal@example.cz"})
        else:
            assert body["pecet"] == "PECET"
            reply({"pristup": "T", "plati": 3600})

    def drive(self, route: Route) -> None:
        req = route.request
        url = urlsplit(req.url)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}

        def reply(obj: dict, status: int = 200) -> None:
            route.fulfill(status=status, headers=CORS, content_type="application/json", body=json.dumps(obj))

        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS)
            return
        assert req.headers["authorization"] == "Bearer T"
        fid = url.path.removeprefix("/drive/v3/files").strip("/")
        if url.path.startswith("/upload/"):
            raw = req.post_data_buffer or b""
            border = re.search(r"boundary=(\S+)", req.headers["content-type"]).group(1).encode()
            _, meta, content, _ = raw.split(b"--" + border)
            self.save(json.loads(meta.split(b"\r\n\r\n", 1)[1]), content.split(b"\r\n\r\n", 1)[1][:-2], reply)
        elif req.method == "POST":
            self.save(json.loads(req.post_data or "{}"), b"", reply)
        elif req.method == "DELETE":
            self.files = {k: v for k, v in self.files.items() if k != fid and fid not in v.get("parents", [])}
            route.fulfill(status=204, headers=CORS)
        elif fid:
            route.fulfill(status=200, headers=CORS, body=self.files[fid]["content"])
        else:
            found = list(reversed(self.files.values()))
            if self.honour_owner_query and "'me' in owners" in q["q"]:
                found = [f for f in found if f["ownedByMe"]]
            for kind in re.findall(r"value='(\w+)'", q["q"]):
                found = [f for f in found if f["appProperties"]["lovec"] == kind]
            if parent := re.search(r"'([^']+)' in parents", q["q"]):
                found = [f for f in found if parent.group(1) in f.get("parents", [])]
            reply({"files": [{k: v for k, v in f.items() if k != "content"} for f in found]})

    def save(self, meta: dict, content: bytes, reply) -> None:
        fid = f"soubor{len(self.files)}"
        self.files[fid] = {"ownedByMe": True, "shared": False, **meta, "id": fid, "createdTime": f"2026-12-22T10:00:{len(self.files):02d}Z", "size": str(len(content)), "content": content}
        reply({"id": fid})

    def kind(self, name: str) -> list[dict]:
        return [f for f in self.files.values() if f["appProperties"]["lovec"] == name]


def _add_find(page: Page, name: str) -> None:
    locators.nav_button(page, "Mapa").click()
    locators.add_find_button(page).click()
    dlg = locators.add_find_modal(page)
    dlg.locator("#btn-loc-cross").click()
    dlg.locator("#find-name").fill(name)
    dlg.locator("#find-photo").set_input_files([str(ROOT / "icons" / "icon-192.png")])
    expect(dlg.locator("[data-photo-slot]")).to_have_count(1)
    dlg.locator("#btn-save-find").click()
    expect(dlg).to_be_hidden()


def _open(session: TestSession, base: str = APP) -> Page:
    session.page.goto(base)
    session.page.wait_for_function("document.querySelector('#btn-startup-google') && !document.querySelector('#btn-startup-google').classList.contains('hidden')")
    return session.page


@test_case(
    area=AREA, tier=1, items=(31,),
    description="Přihlášení přes Google zapne zálohu na Disk a na druhém telefonu (i na jiné adrese) se data vrátí samy.",
)
def test_t1_google_login_backs_up_and_restores_elsewhere(session: TestSession) -> None:
    google = FakeGoogle()
    google.install(session)
    page = _open(session)
    page.locator("#startup-modal [data-action='close-modals']").click()
    _add_find(page, "Kus na Disk")
    locators.nav_button(page, "Domů").click()
    page.locator("#home-backup-status").click()
    expect(page.locator("#btn-backup-enable")).to_have_text("Bez účtu, s kódem")
    page.locator("#btn-backup-google").click()
    page.wait_for_function("(document.querySelector('#home-backup-title')?.textContent || '').startsWith('Zálohováno')")
    assert page.url == APP, f"Kód nesmí zůstat v adrese: {page.url}"
    assert len(google.kind("slozka")) == 1 and len(google.kind("foto")) == 1 and len(google.kind("snimek")) == 1
    assert "Kus na Disk" in google.kind("snimek")[0]["content"].decode()

    page.locator("#home-backup-status").click()
    expect(page.locator("#backup-account")).to_contain_text("michal@example.cz")
    expect(page.locator("#btn-backup-google")).to_be_hidden()
    page.locator("#btn-backup-now").click()
    page.wait_for_function("(document.querySelector('#toast')?.textContent || '').includes('hotová')")
    assert len(google.kind("foto")) == 1 and len(google.kind("snimek")) == 2, "Stejná fotka se nenahrává dvakrát"

    with session.new_session() as s2:
        google.install(s2)
        p2 = _open(s2, PAGES)
        p2.locator("#btn-startup-google").click()
        p2.locator("[data-snapshot-id]").first.click()
        expect(p2.locator("#import-options-modal")).to_be_visible()
        assert p2.url == PAGES
        p2.locator("[data-action='import-merge']").click()
        p2.wait_for_function("(localStorage.getItem('vltavinLovecFinds') || '').includes('Kus na Disk')")
        locators.nav_button(p2, "Zápisník").click()
        expect(p2.locator("#logbook-list img[data-photo-id]").first).to_be_visible()


@test_case(
    area=AREA, tier=1, items=(31,),
    description="Při přihlášení se nic neodešle, dokud člověk neodpoví na nabídku obnovy; smazání z Disku uklidí složku.",
)
def test_t1_google_waits_for_restore_answer_and_deletes(session: TestSession) -> None:
    google = FakeGoogle()
    google.install(session)
    google.save({"name": "slozka", "appProperties": {"lovec": "slozka"}}, b"", lambda _r: None)
    google.save({"name": "stara", "parents": ["soubor0"], "appProperties": {"lovec": "snimek", "nalezy": "7"}}, b"{}", lambda _r: None)
    page = _open(session)
    page.locator("#startup-modal [data-action='close-modals']").click()
    _add_find(page, "Místní kus")
    locators.nav_button(page, "Domů").click()
    page.locator("#home-backup-status").click()
    page.locator("#btn-backup-google").click()
    answer = page.get_by_role("button", name="Teď ne")
    expect(answer).to_be_visible(timeout=10000)
    page.wait_for_timeout(9500)
    assert len(google.kind("snimek")) == 1, "Nová záloha nesmí předběhnout odpověď"
    answer.click()
    page.wait_for_function("(document.querySelector('#home-backup-title')?.textContent || '').startsWith('Zálohováno')")
    assert len(google.kind("snimek")) == 2

    page.locator("#home-backup-status").click()
    page.locator("#btn-backup-delete").click()
    page.get_by_role("button", name="Smazat z Disku").last.click()
    expect(page.locator("#auto-backup-title")).to_have_text("Automatická záloha je vypnutá")
    assert google.files == {}


@test_case(
    area=AREA, tier=1, items=(31,),
    description="Záloha nikdy nejde do složky nasdílené od cizího ani do vlastní složky, kterou vidí někdo další.",
)
def test_t1_google_never_backs_up_into_shared_folder(session: TestSession) -> None:
    google = FakeGoogle()
    google.install(session)
    ignore = lambda _r: None  # noqa: E731
    google.save({"name": "cizi", "ownedByMe": False, "shared": True, "appProperties": {"lovec": "slozka"}}, b"", ignore)
    google.save({"name": "cizi zaloha", "ownedByMe": False, "shared": True, "parents": ["soubor0"], "appProperties": {"lovec": "snimek", "nalezy": "9"}}, b"{}", ignore)
    google.save({"name": "moje nasdilena", "shared": True, "appProperties": {"lovec": "slozka"}}, b"", ignore)
    # I kdyby Disk podmínku na vlastníka v dotazu přešel, appka si ho ověří sama.
    google.honour_owner_query = False
    page = _open(session)
    page.locator("#startup-modal [data-action='close-modals']").click()
    _add_find(page, "Tajný kus")
    locators.nav_button(page, "Domů").click()
    page.locator("#home-backup-status").click()
    page.locator("#btn-backup-google").click()
    page.wait_for_function("(document.querySelector('#home-backup-title')?.textContent || '').startsWith('Zálohováno')")
    own = [f for f in google.kind("slozka") if f["ownedByMe"] and not f["shared"]]
    assert len(own) == 1, "Má vzniknout nová soukromá složka"
    mine = [f for f in google.kind("snimek") + google.kind("foto") if f["ownedByMe"]]
    assert len(mine) == 2 and all(f["parents"] == [own[0]["id"]] for f in mine)

    # Když člověk složku později nasdílí, nová soukromá dostane i dřív nahrané fotky.
    own[0]["shared"] = True
    page.locator("#home-backup-status").click()
    page.locator("#btn-backup-now").click()
    page.wait_for_function("(document.querySelector('#toast')?.textContent || '').includes('hotová')")
    fresh = [f for f in google.kind("slozka") if f["ownedByMe"] and not f["shared"]]
    assert len(fresh) == 1
    assert sorted(f["appProperties"]["lovec"] for f in google.files.values() if f.get("parents") == [fresh[0]["id"]]) == ["foto", "snimek"]
    page.keyboard.press("Escape")

    page.locator("#home-backup-status").click()
    page.locator("#btn-backup-delete").click()
    page.get_by_role("button", name="Smazat z Disku").last.click()
    expect(page.locator("#auto-backup-title")).to_have_text("Automatická záloha je vypnutá")
    assert set(google.files) == {"soubor0", "soubor1"}, "Cizí složky se mazání netýká"


@test_case(
    area=AREA, tier=1, items=(31,),
    description="Zrušené, podvržené i vypršelé přihlášení řekne proč; odhlášení nechá zálohy na Disku.",
)
def test_t1_google_login_failures_and_logout(session: TestSession) -> None:
    google = FakeGoogle()
    google.install(session)
    session.ignore_console_error("401")
    page = _open(session)

    # Cizí odkaz s kódem nesmí telefon přihlásit na cizí účet.
    page.goto(f"{APP}?x#google?code=cizi&state=v.cizi")
    expect(page.locator("#toast")).to_contain_text("nedokončilo")
    assert page.evaluate("localStorage.getItem('vltavinGoogle_v1')") is None and google.tokens == 0

    google.deny = True
    page.locator("#btn-startup-google").click()
    expect(page.locator("#toast")).to_contain_text("zrušili")
    google.deny = False
    page.wait_for_function("!document.querySelector('#btn-startup-google').classList.contains('hidden')")
    page.locator("#btn-startup-google").click()
    page.wait_for_function("localStorage.getItem('vltavinGoogle_v1') !== null")
    expect(page.locator("#startup-modal")).to_be_hidden()
    _add_find(page, "Druhý kus")
    page.wait_for_function("(document.querySelector('#home-backup-title')?.textContent || '').startsWith('Zálohováno')", timeout=20000)

    google.valid = False
    page.reload()
    page.wait_for_function("!document.querySelector('#btn-startup-google').classList.contains('hidden')")
    locators.nav_button(page, "Domů").click()
    page.locator("#home-backup-status").click()
    page.locator("#btn-backup-now").click()
    expect(page.locator("#auto-backup-title")).to_have_text("Přihlaste se znovu")
    expect(page.locator("#btn-backup-google")).to_be_visible()

    before = len(google.files)
    page.locator("#btn-backup-disable").click()
    page.get_by_role("button", name="Vypnout", exact=True).last.click()
    expect(page.locator("#auto-backup-title")).to_have_text("Automatická záloha je vypnutá")
    assert page.evaluate("localStorage.getItem('vltavinGoogle_v1')") is None and len(google.files) == before


@test_case(
    area=AREA, tier=1, items=(31,),
    description="Dokud není přihlášení na serveru nastavené, appka ho nenabízí; WebDAV je pryč a zásady soukromí jdou otevřít.",
)
def test_t1_google_hidden_until_configured(session: TestSession) -> None:
    google = FakeGoogle()
    google.enabled = False
    google.install(session)
    page = session.page
    page.goto(APP)
    page.wait_for_timeout(1500)
    expect(page.locator("#btn-startup-google")).to_be_hidden()
    page.locator("#startup-modal [data-action='close-modals']").click()
    page.locator("#home-backup-status").click()
    expect(page.locator("#btn-backup-google")).to_be_hidden()
    expect(page.locator("#btn-backup-enable")).to_have_text("Zapnout automatickou zálohu")
    assert "webdav" not in page.locator("#settings-modal").inner_text().lower()
    page.get_by_role("link", name="Zásady soukromí").click()
    expect(page.get_by_role("heading", level=1)).to_have_text("Zásady soukromí")

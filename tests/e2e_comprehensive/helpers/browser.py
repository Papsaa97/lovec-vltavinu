"""Playwright context isolation, network MockRouter, device sensor spies, WebAuthn, IDB & artifact validators."""

from __future__ import annotations

import csv
import functools
import hashlib
import io
import json
import struct
import zlib
from typing import Any, Callable
from urllib.parse import urlsplit

from playwright.sync_api import Browser, BrowserContext, CDPSession, ConsoleMessage, Dialog, Page, Route, expect

from ..fixtures import gis_mocks, weather_mocks
from .server import SUBPATH_PREFIX, TestHTTPServer

FONT_CDN_HOSTS = ("fonts.googleapis.com", "fonts.gstatic.com")
WEBDAV_MOCK_HOSTS = ("webdav.example.test", "cloud.example.test")

DEVICE_MOCK_SCRIPT = r"""
(() => {
    const GPS_DEFAULT_KEY = '__e2eGpsDefault';
    let initialCoords = { latitude: 48.8180, longitude: 14.5620, accuracy: 10 };
    try {
        const saved = sessionStorage.getItem(GPS_DEFAULT_KEY);
        if (saved) {
            const parsed = JSON.parse(saved);
            if (parsed && typeof parsed.latitude === 'number' && typeof parsed.longitude === 'number') {
                initialCoords = {
                    latitude: parsed.latitude,
                    longitude: parsed.longitude,
                    accuracy: typeof parsed.accuracy === 'number' ? parsed.accuracy : 10
                };
            }
        }
    } catch {}

    window.__gpsMock = {
        watchCalls: 0,
        clearCalls: 0,
        getCalls: 0,
        nextId: 1,
        callbacks: {},
        errorCallbacks: {},
        lastCoords: initialCoords,
        setDefaultCoords(lat, lng, accuracy = 10) {
            const coords = { latitude: lat, longitude: lng, accuracy };
            this.lastCoords = coords;
            try {
                sessionStorage.setItem(GPS_DEFAULT_KEY, JSON.stringify(coords));
            } catch {}
        },
        emit(lat, lng, accuracy = 8) {
            this.lastCoords = { latitude: lat, longitude: lng, accuracy };
            for (const cb of Object.values(this.callbacks)) {
                cb({
                    coords: { latitude: lat, longitude: lng, accuracy },
                    timestamp: Date.now()
                });
            }
        },
        emitError(code = 1, message = 'User denied Geolocation') {
            for (const errCb of Object.values(this.errorCallbacks)) {
                if (typeof errCb === 'function') {
                    errCb({ code, message });
                }
            }
        }
    };

    Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
            watchPosition(success, error) {
                const id = window.__gpsMock.nextId++;
                window.__gpsMock.watchCalls++;
                window.__gpsMock.callbacks[id] = success;
                if (error) window.__gpsMock.errorCallbacks[id] = error;
                setTimeout(() => {
                    if (window.__gpsMock.callbacks[id]) {
                        success({
                            coords: { ...window.__gpsMock.lastCoords },
                            timestamp: Date.now()
                        });
                    }
                }, 15);
                return id;
            },
            clearWatch(id) {
                window.__gpsMock.clearCalls++;
                delete window.__gpsMock.callbacks[id];
                delete window.__gpsMock.errorCallbacks[id];
            },
            getCurrentPosition(success) {
                window.__gpsMock.getCalls++;
                success({
                    coords: { ...window.__gpsMock.lastCoords },
                    timestamp: Date.now()
                });
            }
        }
    });

    window.__wakeLockActive = false;
    window.__wakeLockCalls = 0;
    Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
            async request() {
                window.__wakeLockCalls++;
                window.__wakeLockActive = true;
                const listeners = [];
                return {
                    released: false,
                    addEventListener(ev, fn) { if (ev === 'release') listeners.push(fn); },
                    removeEventListener(ev, fn) {
                        if (ev === 'release') {
                            const idx = listeners.indexOf(fn);
                            if (idx >= 0) listeners.splice(idx, 1);
                        }
                    },
                    async release() {
                        window.__wakeLockActive = false;
                        this.released = true;
                        listeners.forEach((fn) => fn());
                    }
                };
            }
        }
    });

    window.__vibrateLog = [];
    Object.defineProperty(Navigator.prototype, 'vibrate', {
        configurable: true,
        value(pattern) {
            window.__vibrateLog.push({ pattern, ts: Date.now() });
            return true;
        }
    });

    window.__compassMock = {
        permissionOverride: null,
        mockPermission(state) {
            this.permissionOverride = state;
            if (typeof window.DeviceOrientationEvent !== 'undefined') {
                Object.defineProperty(window.DeviceOrientationEvent, 'requestPermission', {
                    configurable: true,
                    value: async () => state
                });
            }
        },
        emitHeading(alpha, opts = {}) {
            const { beta = 0, gamma = 0, absolute = true, webkitCompassHeading = null } = opts;
            const eventName = absolute ? 'deviceorientationabsolute' : 'deviceorientation';
            const ev = new DeviceOrientationEvent(eventName, {
                alpha,
                beta,
                gamma,
                absolute
            });
            if (webkitCompassHeading !== null) {
                Object.defineProperty(ev, 'webkitCompassHeading', { value: webkitCompassHeading });
            }
            window.dispatchEvent(ev);
        }
    };

    window.__installFilePickerMock = (filenameCapture = null) => {
        window.__savedViaPicker = [];
        window.showSaveFilePicker = async (opts = {}) => {
            let chunks = [];
            return {
                name: opts.suggestedName || filenameCapture || 'backup.zip',
                async createWritable() {
                    return {
                        async write(data) {
                            if (data instanceof Blob) {
                                chunks.push(new Uint8Array(await data.arrayBuffer()));
                            } else if (data instanceof ArrayBuffer) {
                                chunks.push(new Uint8Array(data));
                            } else if (ArrayBuffer.isView(data)) {
                                chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
                            } else {
                                chunks.push(new TextEncoder().encode(String(data)));
                            }
                        },
                        async close() {
                            const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
                            const out = new Uint8Array(total);
                            let off = 0;
                            for (const c of chunks) {
                                out.set(c, off);
                                off += c.byteLength;
                            }
                            window.__savedViaPicker.push({
                                name: opts.suggestedName || 'backup.zip',
                                byteLength: total,
                                bytes: Array.from(out)
                            });
                        }
                    };
                }
            };
        };
    };

    window.__installShareMock = (shouldSucceed = true) => {
        window.__shareCalls = [];
        Object.defineProperty(navigator, 'canShare', {
            configurable: true,
            value: () => true
        });
        Object.defineProperty(navigator, 'share', {
            configurable: true,
            value: async (data) => {
                window.__shareCalls.push({
                    title: data?.title || '',
                    text: data?.text || '',
                    fileCount: Array.isArray(data?.files) ? data.files.length : 0,
                    fileNames: Array.isArray(data?.files) ? data.files.map((f) => f.name) : []
                });
                if (!shouldSucceed) {
                    throw new DOMException('Share cancelled', 'AbortError');
                }
            }
        });
    };
})();
"""


def test_case(
    *,
    area: str,
    tier: int,
    items: tuple[int, ...] = (),
    viewport: str = "mobile",
    subpath: bool = False,
    description: str = "",
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Attach structured test discovery metadata to an E2E test function."""

    def decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
        fn._e2e_meta = {  # type: ignore[attr-defined]
            "area": area,
            "tier": tier,
            "items": list(items),
            "viewport": viewport,
            "subpath": subpath,
            "description": description or (fn.__doc__ or "").strip(),
        }
        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            return fn(*args, **kwargs)
        wrapper._e2e_meta = fn._e2e_meta  # type: ignore[attr-defined]
        return wrapper

    return decorator


def _is_map_tile_url(url: str) -> bool:
    """Identify external map-tile endpoints (strictly excluding localhost shell, Open-Meteo, WebDAV, /identify, /query)."""
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower()
    path = parsed.path.lower()
    query = parsed.query.lower()

    if parsed.scheme in ("data", "blob") or host in ("localhost", "127.0.0.1"):
        return False
    if "api.open-meteo.com" in host:
        return False
    if any(h in host for h in WEBDAV_MOCK_HOSTS) or any(h in host for h in FONT_CDN_HOSTS):
        return False
    if "/identify" in path or "/query" in path or "getfeatureinfo" in query or "wmtscapabilities" in path:
        return False

    if "tile.openstreetmap.org" in host or "arcgisonline.com" in host or "opentopomap.org" in host:
        return True
    if "ags.cuzk.gov.cz" in host:
        return any(seg in path for seg in ("ortofoto_wm", "ztm_wm", "dmr5g"))
    if "mapy.geology.cz" in host or "gis.nature.cz" in host:
        return "/export" in path
    if "services.cuzk.gov.cz" in host:
        return "local-km-wms" in path or "local-km-wmts" in path or "cuzk" in path
    if "mze.gov.cz" in host or "eagri.cz" in host:
        return True
    return False


class MockRouter:
    """Deterministic context-level Playwright route interceptor (handles SW + offline + GIS + Weather + WebDAV)."""

    def __init__(self, *, subpath_prefix: str | None = None) -> None:
        self.offline: bool = False
        self.subpath_prefix: str | None = subpath_prefix.rstrip("/") if subpath_prefix else None
        self._subpath_navigated: bool = False
        self.weather_mode: str = "5_region_ranked"
        self.geology_mode: str = "normal"
        self.fail_hosts: set[str] = set()
        self.webdav_store: dict[str, bytes] = {}
        self.webdav_status_override: int | None = None

        self.matched_requests: list[dict[str, Any]] = []
        self.font_cdn_requests: list[str] = []
        self.unexpected_external_requests: list[str] = []
        self.aborted_offline_tile_urls: set[str] = set()
        self.subpath_escaped_requests: list[str] = []
        self._custom_handlers: list[tuple[Callable[[str, str], bool], Callable[[Route], None]]] = []

    def set_offline(self, offline: bool) -> None:
        self.offline = bool(offline)

    def add_custom_handler(
        self,
        predicate: Callable[[str, str], bool],
        handler: Callable[[Route], None],
    ) -> None:
        self._custom_handlers.append((predicate, handler))

    def _record(self, url: str, method: str, resource_type: str, handler: str, status: int | str) -> None:
        self.matched_requests.append(
            {
                "url": url,
                "method": method,
                "resource_type": resource_type,
                "handler": handler,
                "status": status,
            }
        )

    def handle_route(self, route: Route) -> None:
        req = route.request
        url = req.url
        method = req.method
        rtype = req.resource_type
        parsed = urlsplit(url)
        host = (parsed.hostname or "").lower()

        # 1. Strict 0-request policy on external Google Fonts CDN (Item 37)
        if any(cdn in host for cdn in FONT_CDN_HOSTS):
            self.font_cdn_requests.append(url)
            self._record(url, method, rtype, "font_cdn_blocked", "aborted")
            route.abort("failed")
            return

        # 2. Local server + data/blob URLs pass through directly (enforcing subpath confinement when active)
        if parsed.scheme in ("data", "blob") or host in ("localhost", "127.0.0.1"):
            if host in ("localhost", "127.0.0.1") and self.subpath_prefix:
                req_path = parsed.path or "/"
                if req_path == self.subpath_prefix or req_path.startswith(f"{self.subpath_prefix}/"):
                    self._subpath_navigated = True
                elif self._subpath_navigated and req_path != "/favicon.ico":
                    self.subpath_escaped_requests.append(url)
            self._record(url, method, rtype, "local", "continue")
            route.continue_()
            return

        # 3. Custom per-test route overrides
        for pred, custom_fn in self._custom_handlers:
            if pred(url, method):
                self._record(url, method, rtype, "custom", "custom")
                custom_fn(route)
                return

        # 4. Explicit offline simulation (context.route fulfills even if context.set_offline(True))
        if self.offline:
            if _is_map_tile_url(url):
                self.aborted_offline_tile_urls.add(url)
            self._record(url, method, rtype, "offline_abort", "internetdisconnected")
            route.abort("internetdisconnected")
            return

        # 5. Open-Meteo Forecast API
        if "api.open-meteo.com" in host:
            status, headers, body = weather_mocks.build_open_meteo_response(url, mode=self.weather_mode)
            self._record(url, method, rtype, f"open_meteo:{self.weather_mode}", status)
            route.fulfill(status=status, headers=headers, body=body)
            return

        # 6. Mock WebDAV endpoint (Item 31)
        if any(h in host for h in WEBDAV_MOCK_HOSTS):
            body_bytes = req.post_data_buffer
            status, headers, body = gis_mocks.handle_webdav_request(
                url,
                method,
                body_bytes,
                self.webdav_store,
                status_override=self.webdav_status_override,
            )
            self._record(url, method, rtype, "webdav", status)
            route.fulfill(status=status, headers=headers, body=body)
            return

        # 7. Czech GIS & global map tile providers
        gis_res = gis_mocks.handle_gis_request(
            url,
            method=method,
            geology_mode=self.geology_mode,
            fail_hosts=self.fail_hosts,
        )
        if gis_res is not None:
            status, headers, body = gis_res
            self._record(url, method, rtype, f"gis:{host}", status)
            route.fulfill(status=status, headers=headers, body=body)
            return

        # 8. Block any unexpected external URL so tests never touch live internet
        self.unexpected_external_requests.append(url)
        self._record(url, method, rtype, "unexpected_external", "blockedbyclient")
        route.abort("blockedbyclient")

    def count_urls_matching(self, substring: str) -> int:
        return sum(1 for item in self.matched_requests if substring in item["url"])


class TestSession:
    """Isolated per-test BrowserContext, Page, MockRouter, sensor spies, and verification helpers."""

    def __init__(
        self,
        browser: Browser,
        base_url: str,
        *,
        server: TestHTTPServer | None = None,
        viewport: str = "mobile",
        use_subpath: bool = False,
        subpath: bool | None = None,
        timeout_ms: int = 5000,
        allow_native_dialogs: bool = False,
        allow_console_errors: bool = False,
        allow_console_warnings: bool = False,
    ) -> None:
        self.browser = browser
        self.base_url = base_url.rstrip("/")
        self.server = server
        self.viewport_mode = viewport
        self.use_subpath = use_subpath if subpath is None else bool(subpath)
        self.timeout_ms = timeout_ms
        self.allow_native_dialogs = allow_native_dialogs
        self.allow_console_errors = allow_console_errors
        self.allow_console_warnings = allow_console_warnings

        if viewport == "desktop":
            ctx_kwargs: dict[str, Any] = {
                "viewport": {"width": 1280, "height": 800},
                "has_touch": False,
                "is_mobile": False,
                "accept_downloads": True,
            }
        else:
            ctx_kwargs = {
                "viewport": {"width": 390, "height": 844},
                "has_touch": True,
                "is_mobile": True,
                "accept_downloads": True,
            }

        self._prev_expect_timeout: float | None = getattr(expect, "_timeout", None)
        expect.set_options(timeout=self.timeout_ms)

        self.context: BrowserContext = browser.new_context(**ctx_kwargs)
        self.router = MockRouter(subpath_prefix=SUBPATH_PREFIX if self.use_subpath else None)
        self.context.route("**/*", self.router.handle_route)
        self.context.add_init_script(DEVICE_MOCK_SCRIPT)

        self.page_errors: list[str] = []
        self.console_errors: list[str] = []
        self.console_warnings: list[str] = []
        self.ignored_offline_tile_errors: list[dict[str, str]] = []
        self.native_dialogs: list[dict[str, str]] = []
        self.ignore_console_patterns: list[str] = []
        self._child_sessions: list["TestSession"] = []
        self._asserted_clean: bool = False
        self._closed: bool = False
        self._cdp_session: CDPSession | None = None

        self.page: Page = self._attach_page_listeners(self.context.new_page())

    def new_session(
        self,
        *,
        viewport: str | None = None,
        use_subpath: bool | None = None,
        timeout_ms: int | None = None,
        allow_native_dialogs: bool = False,
        allow_console_errors: bool = False,
        allow_console_warnings: bool = False,
    ) -> "TestSession":
        """Spawn a separate isolated BrowserContext session sharing the same browser and HTTP server."""
        child = TestSession(
            self.browser,
            self.base_url,
            server=self.server,
            viewport=viewport or self.viewport_mode,
            use_subpath=self.use_subpath if use_subpath is None else use_subpath,
            timeout_ms=timeout_ms or self.timeout_ms,
            allow_native_dialogs=allow_native_dialogs,
            allow_console_errors=allow_console_errors,
            allow_console_warnings=allow_console_warnings,
        )
        self._child_sessions.append(child)
        return child

    def ignore_console_error(self, substring: str) -> None:
        self.ignore_console_patterns.append(substring)

    def _attach_page_listeners(self, page: Page) -> Page:
        page.set_default_timeout(self.timeout_ms)
        page.on("pageerror", lambda err: self.page_errors.append(str(err)))
        page.on("console", self._on_console)
        page.on("dialog", self._on_dialog)
        return page

    def _on_console(self, msg: ConsoleMessage) -> None:
        if msg.type == "error":
            loc_url = ""
            try:
                loc_url = str((msg.location or {}).get("url") or "")
            except Exception:
                loc_url = ""
            if (
                "Failed to load resource:" in msg.text
                and ("net::ERR_FAILED" in msg.text or "net::ERR_INTERNET_DISCONNECTED" in msg.text)
                and (self.router.offline or loc_url in self.router.aborted_offline_tile_urls)
                and loc_url in self.router.aborted_offline_tile_urls
                and _is_map_tile_url(loc_url)
            ):
                self.ignored_offline_tile_errors.append({"url": loc_url, "text": msg.text})
                return
            if any(pat in msg.text for pat in self.ignore_console_patterns):
                return
            self.console_errors.append(msg.text)
        elif msg.type == "warning":
            self.console_warnings.append(msg.text)

    def _on_dialog(self, dialog: Dialog) -> None:
        self.native_dialogs.append({"type": dialog.type, "message": dialog.message})
        dialog.dismiss()

    def new_tab(self) -> Page:
        return self._attach_page_listeners(self.context.new_page())

    def url_for(self, path: str = "/") -> str:
        clean = path if path.startswith("/") else f"/{path}"
        if self.use_subpath:
            return f"{self.base_url}{SUBPATH_PREFIX}{clean}"
        return f"{self.base_url}{clean}"

    def goto(self, path: str = "/", wait_until: str = "networkidle") -> Page:
        self.page.goto(self.url_for(path), wait_until=wait_until)
        return self.page

    def dismiss_startup_if_open(self) -> None:
        modal = self.page.locator("#startup-modal.open")
        if modal.count() > 0 and modal.is_visible():
            modal.locator("button[data-action='close-modals']").click()
            modal.wait_for(state="hidden")

    def open_app(self, path: str = "/", wait_until: str = "networkidle") -> Page:
        self.goto(path, wait_until=wait_until)
        self.dismiss_startup_if_open()
        return self.page

    def set_offline(self, offline: bool) -> None:
        self.router.set_offline(offline)
        self.context.set_offline(offline)

    def set_gps_default(self, lat: float, lng: float, acc: float = 10.0) -> None:
        self.page.evaluate(
            "([lat, lng, acc]) => window.__gpsMock.setDefaultCoords(lat, lng, acc)",
            [lat, lng, acc],
        )

    def emit_gps(self, lat: float, lng: float, accuracy: float = 8.0) -> None:
        self.page.evaluate(
            "([lat, lng, acc]) => window.__gpsMock.emit(lat, lng, acc)",
            [lat, lng, accuracy],
        )

    def emit_compass(
        self,
        alpha: float,
        *,
        beta: float = 0.0,
        gamma: float = 0.0,
        absolute: bool = True,
        webkit_heading: float | None = None,
    ) -> None:
        self.page.evaluate(
            "([a, opts]) => window.__compassMock.emitHeading(a, opts)",
            [alpha, {"beta": beta, "gamma": gamma, "absolute": absolute, "webkitCompassHeading": webkit_heading}],
        )

    def enable_virtual_webauthn(self) -> str:
        """Enable a CTAP2 internal platform virtual authenticator via CDP (requires http://localhost)."""
        if self._cdp_session is None:
            self._cdp_session = self.context.new_cdp_session(self.page)
            self._cdp_session.send("WebAuthn.enable")
        res = self._cdp_session.send(
            "WebAuthn.addVirtualAuthenticator",
            {
                "options": {
                    "protocol": "ctap2",
                    "transport": "internal",
                    "hasResidentKey": True,
                    "hasUserVerification": True,
                    "isUserVerified": True,
                    "automaticPresenceSimulation": True,
                }
            },
        )
        return str(res.get("authenticatorId", ""))

    def read_idb_store(self, store_name: str, db_name: str = "lovecVltavinuDB") -> list[dict[str, Any]]:
        """Read all records from an IndexedDB store, inspecting Blobs into JSON-safe metadata."""
        return self.page.evaluate(
            """async ([dbName, storeName]) => {
                return await new Promise((resolve, reject) => {
                    const req = indexedDB.open(dbName);
                    req.onerror = () => reject(req.error || new Error('IDB open failed'));
                    req.onsuccess = () => {
                        const db = req.result;
                        if (!db.objectStoreNames.contains(storeName)) {
                            db.close();
                            resolve([]);
                            return;
                        }
                        const tx = db.transaction(storeName, 'readonly');
                        const getAll = tx.objectStore(storeName).getAll();
                        getAll.onerror = () => { db.close(); reject(getAll.error); };
                        getAll.onsuccess = async () => {
                            const rows = getAll.result || [];
                            const out = [];
                            for (const row of rows) {
                                if (row && typeof row === 'object' && row.blob instanceof Blob) {
                                    const buf = new Uint8Array(await row.blob.arrayBuffer());
                                    const hex = Array.from(buf.slice(0, 8))
                                        .map((b) => b.toString(16).padStart(2, '0'))
                                        .join('');
                                    const clone = { ...row };
                                    delete clone.blob;
                                    clone.blobInfo = {
                                        size: row.blob.size,
                                        type: row.blob.type,
                                        magicHex: hex
                                    };
                                    out.push(clone);
                                } else {
                                    out.push(row);
                                }
                            }
                            db.close();
                            resolve(out);
                        };
                    };
                });
            }""",
            [db_name, store_name],
        )

    def read_local_storage(self, key: str | None = None, *, parse_json: bool = True) -> Any:
        if key is None:
            raw_map = self.page.evaluate("() => ({ ...localStorage })")
            if not parse_json:
                return raw_map
            out: dict[str, Any] = {}
            for k, v in raw_map.items():
                try:
                    out[k] = json.loads(v)
                except Exception:
                    out[k] = v
            return out
        raw = self.page.evaluate("(k) => localStorage.getItem(k)", key)
        if raw is None or not parse_json:
            return raw
        try:
            return json.loads(raw)
        except Exception:
            return raw

    def read_cache_keys(self, cache_name: str | None = None) -> dict[str, list[str]] | list[str]:
        if cache_name is not None:
            return self.page.evaluate(
                """async (name) => {
                    const exists = await caches.has(name);
                    if (!exists) return [];
                    const c = await caches.open(name);
                    return (await c.keys()).map((r) => r.url);
                }""",
                cache_name,
            )
        return self.page.evaluate(
            """async () => {
                const names = await caches.keys();
                const out = {};
                for (const n of names) {
                    const c = await caches.open(n);
                    out[n] = (await c.keys()).map((r) => r.url);
                }
                return out;
            }"""
        )

    def wait_for_sw_ready(self) -> dict[str, Any]:
        return self.page.evaluate(
            """async () => {
                const reg = await navigator.serviceWorker.ready;
                return {
                    scope: reg.scope,
                    activeState: reg.active ? reg.active.state : null,
                    hasController: Boolean(navigator.serviceWorker.controller)
                };
            }"""
        )

    @staticmethod
    def verify_png_bytes(
        raw_bytes: bytes,
        *,
        min_width: int = 1,
        min_height: int = 1,
        exact_width: int | None = None,
        exact_height: int | None = None,
    ) -> dict[str, int]:
        """Validate PNG signature and IHDR dimensions using pure Python."""
        if len(raw_bytes) < 24 or raw_bytes[:8] != b"\x89PNG\r\n\x1a\n":
            raise AssertionError("Bytes are not a valid PNG image")
        if raw_bytes[12:16] != b"IHDR":
            raise AssertionError("PNG missing IHDR chunk")
        width, height, bit_depth, color_type = struct.unpack(">IIBB", raw_bytes[16:26])
        if width < min_width or height < min_height:
            raise AssertionError(f"PNG too small: {width}x{height} < {min_width}x{min_height}")
        if exact_width is not None and width != exact_width:
            raise AssertionError(f"Expected PNG width {exact_width}, got {width}")
        if exact_height is not None and height != exact_height:
            raise AssertionError(f"Expected PNG height {exact_height}, got {height}")
        return {
            "width": width,
            "height": height,
            "bit_depth": bit_depth,
            "color_type": color_type,
            "byte_length": len(raw_bytes),
        }

    @staticmethod
    def verify_catalog_png(
        png_bytes: bytes,
        forbidden_substrings: tuple[str, ...] | list[str] | None = None,
        *,
        expected_width: int = 1080,
        expected_height: int = 1350,
    ) -> dict[str, Any]:
        """Validate PNG dimensions, inspect tEXt/iTXt/zTXt/eXIf metadata chunks for GPS leaks, and decode RGB stats."""
        info = TestSession.verify_png_bytes(
            png_bytes,
            exact_width=expected_width,
            exact_height=expected_height,
        )
        forbidden = tuple(
            forbidden_substrings
            if forbidden_substrings is not None
            else ("lat", "lng", "48.818", "14.562", "GPS")
        )

        pos = 8
        total_len = len(png_bytes)
        metadata_chunks: list[str] = []
        idat_chunks: list[bytes] = []
        seen_iend = False

        while pos + 12 <= total_len:
            length = struct.unpack(">I", png_bytes[pos : pos + 4])[0]
            ctype = png_bytes[pos + 4 : pos + 8]
            end_data = pos + 8 + length
            if end_data + 4 > total_len:
                raise AssertionError(f"Truncated PNG chunk {ctype!r}")
            data = png_bytes[pos + 8 : end_data]
            expected_crc = struct.unpack(">I", png_bytes[end_data : end_data + 4])[0]
            actual_crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
            if actual_crc != expected_crc:
                raise AssertionError(f"Corrupt PNG chunk CRC in {ctype!r}")

            if ctype == b"IDAT":
                idat_chunks.append(data)
            elif ctype in (b"tEXt", b"iTXt", b"zTXt", b"eXIf"):
                chunk_name = ctype.decode("ascii", errors="replace")
                metadata_chunks.append(chunk_name)
                candidates: list[str] = [
                    data.decode("latin-1", errors="replace"),
                    data.decode("utf-8", errors="replace"),
                ]
                if ctype == b"zTXt":
                    null_idx = data.find(b"\x00")
                    if null_idx != -1 and null_idx + 2 <= len(data) and data[null_idx + 1] == 0:
                        try:
                            decomp = zlib.decompress(data[null_idx + 2 :])
                            candidates.append(decomp.decode("latin-1", errors="replace"))
                            candidates.append(decomp.decode("utf-8", errors="replace"))
                        except Exception:
                            pass
                elif ctype == b"iTXt":
                    idx1 = data.find(b"\x00")
                    if idx1 != -1 and idx1 + 3 <= len(data):
                        comp_flag = data[idx1 + 1]
                        comp_method = data[idx1 + 2]
                        idx2 = data.find(b"\x00", idx1 + 3)
                        idx3 = data.find(b"\x00", idx2 + 1) if idx2 != -1 else -1
                        if idx3 != -1:
                            text_raw = data[idx3 + 1 :]
                            if comp_flag == 1 and comp_method == 0:
                                try:
                                    text_raw = zlib.decompress(text_raw)
                                except Exception:
                                    pass
                            candidates.append(text_raw.decode("utf-8", errors="replace"))
                elif ctype == b"eXIf":
                    candidates.append(data.decode("utf-16-le", errors="replace"))
                    candidates.append(data.decode("utf-16-be", errors="replace"))

                for sub in forbidden:
                    if not sub:
                        continue
                    sub_l = sub.lower()
                    sub_b = sub.encode("utf-8", errors="ignore")
                    if sub_b and sub_b.lower() in data.lower():
                        raise AssertionError(
                            f"Catalog PNG {chunk_name} metadata leaked forbidden string {sub!r}"
                        )
                    for txt in candidates:
                        if sub_l in txt.lower():
                            raise AssertionError(
                                f"Catalog PNG {chunk_name} metadata leaked forbidden string {sub!r}: {txt[:160]!r}"
                            )
            elif ctype == b"IEND":
                seen_iend = True
                pos = end_data + 4
                break

            pos = end_data + 4

        if not idat_chunks or not seen_iend:
            raise AssertionError("PNG missing required IDAT or IEND chunk")

        rgb_bytes: bytes
        channel_extrema: tuple[tuple[int, int], tuple[int, int], tuple[int, int]]
        try:
            from PIL import Image

            with Image.open(io.BytesIO(png_bytes)) as img:
                rgb_img = img.convert("RGB")
                rgb_bytes = rgb_img.tobytes()
                ext = rgb_img.getextrema()
                channel_extrema = (
                    (int(ext[0][0]), int(ext[0][1])),
                    (int(ext[1][0]), int(ext[1][1])),
                    (int(ext[2][0]), int(ext[2][1])),
                )
        except ImportError:
            raw = zlib.decompress(b"".join(idat_chunks))
            w = info["width"]
            h = info["height"]
            ctype_num = info["color_type"]
            bpp = {0: 1, 2: 3, 4: 2, 6: 4}.get(ctype_num)
            if info["bit_depth"] != 8 or bpp is None:
                raise AssertionError(f"Unsupported PNG format for stdlib decode: bit_depth={info['bit_depth']}, color_type={ctype_num}")
            stride = w * bpp
            prev = bytearray(stride)
            rgb_out = bytearray(w * h * 3)
            for y in range(h):
                off = y * (stride + 1)
                ftype = raw[off]
                row = raw[off + 1 : off + 1 + stride]
                cur = bytearray(row)
                if ftype == 1:
                    for i in range(bpp, stride):
                        cur[i] = (cur[i] + cur[i - bpp]) & 0xFF
                elif ftype == 2:
                    for i in range(stride):
                        cur[i] = (cur[i] + prev[i]) & 0xFF
                elif ftype == 3:
                    for i in range(stride):
                        left = cur[i - bpp] if i >= bpp else 0
                        cur[i] = (cur[i] + ((left + prev[i]) >> 1)) & 0xFF
                elif ftype == 4:
                    for i in range(stride):
                        a = cur[i - bpp] if i >= bpp else 0
                        b = prev[i]
                        c = prev[i - bpp] if i >= bpp else 0
                        p = a + b - c
                        pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                        pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                        cur[i] = (cur[i] + pr) & 0xFF
                row_base = y * w * 3
                if bpp == 4:
                    for x in range(w):
                        s = x * 4
                        d = row_base + x * 3
                        rgb_out[d : d + 3] = cur[s : s + 3]
                elif bpp == 3:
                    rgb_out[row_base : row_base + w * 3] = cur
                else:
                    for x in range(w):
                        v = cur[x * bpp]
                        d = row_base + x * 3
                        rgb_out[d] = v
                        rgb_out[d + 1] = v
                        rgb_out[d + 2] = v
                prev = cur
            rgb_bytes = bytes(rgb_out)
            r_vals = rgb_bytes[0::3]
            g_vals = rgb_bytes[1::3]
            b_vals = rgb_bytes[2::3]
            channel_extrema = ((min(r_vals), max(r_vals)), (min(g_vals), max(g_vals)), (min(b_vals), max(b_vals)))

        rgb_sha256 = hashlib.sha256(rgb_bytes).hexdigest()
        sampled = {rgb_bytes[i : i + 3] for i in range(0, len(rgb_bytes), 3 * 257)}
        non_uniform = len(sampled) > 4 and any(hi > lo for lo, hi in channel_extrema)
        if not non_uniform:
            raise AssertionError("Catalog PNG appears blank or uniform")

        return {
            **info,
            "metadata_chunks": metadata_chunks,
            "rgb_sha256": rgb_sha256,
            "channel_extrema": channel_extrema,
            "distinct_sampled_colors": len(sampled),
            "non_uniform": non_uniform,
        }

    @staticmethod
    def verify_csv_bytes(
        raw_bytes: bytes,
        *,
        expected_delimiter: str = ";",
        expect_bom: bool = True,
        min_rows: int = 2,
    ) -> list[list[str]]:
        """Validate UTF-8 BOM, delimiter, and RFC-4180 CSV structure."""
        if expect_bom and not raw_bytes.startswith(b"\xef\xbb\xbf"):
            raise AssertionError("CSV export missing UTF-8 BOM (\\uFEFF)")
        text = raw_bytes.decode("utf-8-sig" if expect_bom else "utf-8")
        rows = list(csv.reader(io.StringIO(text), delimiter=expected_delimiter))
        if len(rows) < min_rows:
            raise AssertionError(f"Expected >= {min_rows} CSV rows, got {len(rows)}: {rows}")
        return rows

    def assert_clean(self) -> None:
        self._asserted_clean = True
        errors: list[str] = []
        if self.page_errors:
            errors.append(f"Uncaught page errors: {self.page_errors}")
        if not self.allow_console_errors and self.console_errors:
            errors.append(f"Console errors: {self.console_errors}")
        if not self.allow_console_warnings and self.console_warnings:
            errors.append(f"Console warnings: {self.console_warnings}")
        if not self.allow_native_dialogs and self.native_dialogs:
            errors.append(f"Forbidden native alert/confirm/prompt dialogs: {self.native_dialogs}")
        if self.router.font_cdn_requests:
            errors.append(f"Forbidden external font CDN requests: {self.router.font_cdn_requests}")
        if self.router.unexpected_external_requests:
            errors.append(f"Unexpected external URLs requested: {self.router.unexpected_external_requests}")
        if self.router.subpath_escaped_requests:
            errors.append(
                f"Subpath-escaped localhost requests (must stay under {self.router.subpath_prefix}/): "
                f"{self.router.subpath_escaped_requests}"
            )
        for idx, child in enumerate(self._child_sessions):
            if not child._asserted_clean:
                try:
                    child.assert_clean()
                except AssertionError as exc:
                    errors.append(f"Child session #{idx + 1} failed assert_clean(): {exc}")
        if errors:
            raise AssertionError(" | ".join(errors))

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        for child in reversed(self._child_sessions):
            child.close()
        self._child_sessions.clear()
        try:
            self.context.close()
        except Exception:
            pass
        restore_timeout = self._prev_expect_timeout if self._prev_expect_timeout is not None else 5000
        expect.set_options(timeout=restore_timeout)

    def __enter__(self) -> "TestSession":
        expect.set_options(timeout=self.timeout_ms)
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.close()


verify_catalog_png = TestSession.verify_catalog_png

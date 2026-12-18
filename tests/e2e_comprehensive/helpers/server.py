"""Ephemeral localhost HTTP server supporting root + /lovec-vltavinu/ dual-mount and dynamic sw_override."""

from __future__ import annotations

import contextlib
import functools
import http.server
import os
import posixpath
import socketserver
import threading
from http import HTTPStatus
from pathlib import Path
from typing import Iterator
from urllib.parse import unquote, urlsplit

REPO_ROOT = Path(__file__).resolve().parents[3]
SUBPATH_PREFIX = "/lovec-vltavinu"


class _ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class _DualMountHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".woff2": "font/woff2",
        ".svg": "image/svg+xml",
        ".js": "application/javascript",
        ".mjs": "application/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".gz": "application/gzip",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".html": "text/html; charset=utf-8",
    }

    def __init__(self, *args, test_server: "TestHTTPServer", **kwargs):
        self._test_server = test_server
        super().__init__(*args, **kwargs)

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def _strip_subpath(self, raw_path: str) -> str:
        parsed = urlsplit(raw_path)
        clean = parsed.path or "/"
        if clean == f"{SUBPATH_PREFIX}/":
            return "/"
        if clean.startswith(f"{SUBPATH_PREFIX}/"):
            return clean[len(SUBPATH_PREFIX) :]
        return clean

    def _is_forbidden_traversal(self, raw_path: str) -> bool:
        for candidate in (urlsplit(raw_path).path, self._strip_subpath(raw_path)):
            decoded = unquote(candidate).replace("\\", "/")
            if any(part == ".." for part in decoded.split("/")):
                return True
        return False

    def translate_path(self, path: str) -> str:
        parsed_path = urlsplit(path).path
        stripped = self._strip_subpath(parsed_path)
        decoded = unquote(stripped)
        norm = posixpath.normpath(decoded)
        parts = [p for p in norm.split("/") if p and p not in (".", "..")]
        candidate = os.path.join(self.directory, *parts) if parts else self.directory
        root_real = os.path.realpath(self.directory)
        cand_real = os.path.realpath(candidate)
        if cand_real != root_real and not cand_real.startswith(root_real + os.sep):
            return os.path.join(root_real, "__forbidden_traversal__")
        return candidate

    def _serve_sw_js(self, send_body: bool) -> bool:
        normalized = self._strip_subpath(self.path)
        if normalized != "/sw.js":
            return False

        override = self._test_server.get_sw_override()
        if override is not None:
            body = override if isinstance(override, bytes) else override.encode("utf-8")
        else:
            sw_path = Path(self.directory) / "sw.js"
            if not sw_path.is_file():
                self.send_error(HTTPStatus.NOT_FOUND, "sw.js not found")
                return True
            body = sw_path.read_bytes()

        # Deliberately omit Last-Modified and ignore If-Modified-Since so reg.update() always sees 200 OK.
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if send_body:
            self.wfile.write(body)
        return True

    def _handle_common(self, method: str, send_body: bool):
        parsed = urlsplit(self.path)
        self._test_server._record_hit(self._strip_subpath(self.path), parsed.path, method)

        if self._is_forbidden_traversal(self.path):
            self.send_error(HTTPStatus.FORBIDDEN, "Forbidden path")
            return None

        if parsed.path == SUBPATH_PREFIX:
            target = f"{SUBPATH_PREFIX}/" + (f"?{parsed.query}" if parsed.query else "")
            self.send_response(HTTPStatus.MOVED_PERMANENTLY)
            self.send_header("Location", target)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None

        if self._serve_sw_js(send_body=send_body):
            return None

        return self.send_head()

    def do_GET(self) -> None:
        f = self._handle_common("GET", send_body=True)
        if f is not None:
            try:
                self.copyfile(f, self.wfile)
            finally:
                f.close()

    def do_HEAD(self) -> None:
        f = self._handle_common("HEAD", send_body=False)
        if f is not None:
            f.close()


class TestHTTPServer:
    """Thread-safe ephemeral localhost HTTP server with subpath dual-mount and in-memory sw.js override."""

    def __init__(self, root_dir: Path | str = REPO_ROOT):
        self.root_dir = Path(root_dir).resolve()
        self._lock = threading.Lock()
        self._sw_override: bytes | None = None
        self._hits: list[dict[str, str]] = []
        self._server: _ThreadedHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def port(self) -> int:
        if self._server is None:
            raise RuntimeError("Server is not running")
        return int(self._server.server_address[1])

    @property
    def base_url(self) -> str:
        # Use http://localhost:<port> (never 127.0.0.1) so WebAuthn RP ID & SW secure context succeed.
        return f"http://localhost:{self.port}"

    @property
    def subpath_url(self) -> str:
        return f"{self.base_url}{SUBPATH_PREFIX}/"

    def start(self) -> "TestHTTPServer":
        if self._server is not None:
            return self
        handler_cls = functools.partial(
            _DualMountHandler,
            directory=str(self.root_dir),
            test_server=self,
        )
        self._server = _ThreadedHTTPServer(("127.0.0.1", 0), handler_cls)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        if self._server is not None:
            try:
                self._server.shutdown()
            finally:
                self._server.server_close()
                self._server = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def __enter__(self) -> "TestHTTPServer":
        return self.start()

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.stop()

    def set_sw_override(self, content: str | bytes | None) -> None:
        with self._lock:
            if content is None:
                self._sw_override = None
            elif isinstance(content, bytes):
                self._sw_override = content
            else:
                self._sw_override = content.encode("utf-8")

    def clear_sw_override(self) -> None:
        self.set_sw_override(None)

    def get_sw_override(self) -> bytes | None:
        with self._lock:
            return self._sw_override

    @contextlib.contextmanager
    def override_sw(self, content: str | bytes) -> Iterator[None]:
        self.set_sw_override(content)
        try:
            yield
        finally:
            self.clear_sw_override()

    def _record_hit(self, normalized_path: str, raw_path: str, method: str) -> None:
        with self._lock:
            self._hits.append({"normalized": normalized_path, "raw": raw_path, "method": method})

    def get_hits(self, normalized_path: str | None = None) -> list[dict[str, str]]:
        with self._lock:
            if normalized_path is None:
                return list(self._hits)
            return [h for h in self._hits if h["normalized"] == normalized_path]

    def count_hits(self, normalized_path: str) -> int:
        return len(self.get_hits(normalized_path))

    def reset_hits(self) -> None:
        with self._lock:
            self._hits.clear()

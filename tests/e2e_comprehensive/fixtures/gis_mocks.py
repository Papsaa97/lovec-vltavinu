"""Deterministic Czech GIS, tile overlay, and WebDAV cloud sync mocks."""

from __future__ import annotations

import json
import re
import struct
import zlib
from typing import Any
from urllib.parse import parse_qs, urlsplit

from .sample_data import EMERALD_JPG


def _make_png(width: int, height: int, color_type: int, pixel: bytes) -> bytes:
    """Create a valid uncompressed-filter PNG using stdlib zlib + struct."""
    row = b"\x00" + (pixel * width)
    raw = row * height

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)
    idat = zlib.compress(raw, level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", idat)
        + chunk(b"IEND", b"")
    )


# Pre-generated deterministic 256x256 PNG tiles + grayscale DMR5G hillshade
PNG_256_OSM = _make_png(256, 256, 6, b"\xee\xf6\xf1\xff")
PNG_256_TOPO = _make_png(256, 256, 6, b"\xf4\xf1\xe2\xff")
PNG_256_ORTOFOTO = _make_png(256, 256, 6, b"\x4c\x6b\x41\xff")
PNG_256_DMR5G_GRAY = _make_png(256, 256, 0, b"\x90")
PNG_256_GEOLOGY = _make_png(256, 256, 6, b"\x6e\xb5\x84\x99")
PNG_256_AOPK = _make_png(256, 256, 6, b"\xdc\x26\x26\x66")
PNG_256_KATASTR = _make_png(256, 256, 6, b"\x33\x41\x55\x88")
PNG_256_LPIS = _make_png(256, 256, 6, b"\xca\x8a\x04\x77")

# Valid JPEG bytes (200 image/jpeg)
JPEG_TILE_BYTES = EMERALD_JPG

# Live-observed 2,674 B HTML placeholder returned by cuzk WMTS when z <= 16
_HTML_HEAD = "<!DOCTYPE html><html><head><title>Cuzk WMTS zoom limit</title></head><body>"
_HTML_TAIL = "</body></html>"
_PAD_LEN = 2674 - len(_HTML_HEAD.encode("utf-8")) - len(_HTML_TAIL.encode("utf-8"))
CUZK_KM_WMTS_PLACEHOLDER_HTML = (_HTML_HEAD + ("x" * max(0, _PAD_LEN)) + _HTML_TAIL).encode("utf-8")

_TILE_ZXY_RE = re.compile(r"/(?:tile|GoogleMapsCompatible|default028mm)/(\d+)/(\d+)/(\d+)")
_WMTS_ZXY_RE = re.compile(r"/(\d+)/(\d+)/(\d+)(?:\.[a-zA-Z]+)?$")


def _extract_zoom(url: str) -> int | None:
    path = urlsplit(url).path
    m = _TILE_ZXY_RE.search(path) or _WMTS_ZXY_RE.search(path)
    if m:
        return int(m.group(1))
    return None


def _parse_lng_lat_from_query(url: str) -> tuple[float, float] | None:
    qs = parse_qs(urlsplit(url).query)
    geom = qs.get("geometry", [""])[0]
    if "," in geom:
        parts = geom.split(",")
        try:
            return float(parts[0]), float(parts[1])
        except ValueError:
            return None
    return None


def _near(lng_lat: tuple[float, float] | None, target_lat: float, target_lng: float, tol: float = 0.045) -> bool:
    if lng_lat is None:
        return False
    lng, lat = lng_lat
    return abs(lat - target_lat) <= tol and abs(lng - target_lng) <= tol


def _cgs_identify_payload(url: str, geology_mode: str) -> dict[str, Any]:
    if geology_mode == "error_499":
        return {"error": {"code": 499, "message": "Token Required", "details": []}}
    if geology_mode == "empty":
        return {"results": []}

    coords = _parse_lng_lat_from_query(url)
    if _near(coords, 48.7945, 14.5530, tol=0.012):
        return {
            "results": [
                {
                    "layerId": 2,
                    "layerName": "Horniny",
                    "displayFieldName": "Číslo listu ZM50",
                    "value": "3224",
                    "attributes": {
                        "OBJECTID": "142283",
                        "Hornina": "písčito-hlinitý až hlinito-písčitý sediment",
                        "Horninový typ": "sediment nezpevněný",
                        "Index": "12",
                        "Soustava": "Český masiv - pokryvné útvary a postvariské magmatity",
                        "Oblast": "kvartér",
                        "Region": "Null",
                        "Regionální jednotka": "Null",
                        "Shape": "Polygon",
                        "Geneze": "deluviální",
                        "Éra": "KENOZOIKUM",
                        "Útvar": "KVARTÉR",
                        "Oddělení": " ",
                        "Stupeň": " ",
                        "Souvrství": "Null",
                        "Vrstvy": "Null",
                        "Textura horniny": "Null",
                        "Minerální složení": "pestré",
                        "Zrnitost horniny": "písčito-hlinitá až hlinito-písčitá",
                        "Barva horniny": "různá",
                        "Číslo listu ZM50": "3224",
                    },
                }
            ]
        }

    if _near(coords, 48.8180, 14.5620, tol=0.012):
        return {
            "results": [
                {
                    "layerId": 2,
                    "layerName": "Horniny",
                    "displayFieldName": "Číslo listu ZM50",
                    "value": "3224",
                    "attributes": {
                        "OBJECTID": "110501",
                        "Hornina": "granit",
                        "Horninový typ": "magmatit hlubinný",
                        "Oblast": "moldanubická oblast (moldanubikum)",
                        "Geneze": "intruzivní",
                        "Éra": "PALEOZOIKUM",
                        "Útvar": "KARBON",
                        "Region": "Null",
                        "Souvrství": "Null",
                        "Číslo listu ZM50": "3224",
                    },
                }
            ]
        }

    return {
        "results": [
            {
                "layerId": 2,
                "layerName": "Horniny",
                "displayFieldName": "Číslo listu ZM50",
                "value": "3223",
                "attributes": {
                    "OBJECTID": "99001",
                    "Hornina": "neogenní vltavínové štěrkopísky a písky",
                    "Horninový typ": "sediment nezpevněný",
                    "Oblast": "jihočeské pánve",
                    "Éra": "KENOZOIKUM",
                    "Útvar": "NEOGÉN",
                    "Region": "Null",
                },
            }
        ]
    }


def _aopk_identify_payload(url: str) -> dict[str, Any]:
    coords = _parse_lng_lat_from_query(url)
    # Čertova stěna-Luč (48.628, 14.272)
    if _near(coords, 48.6280, 14.2720, tol=0.04):
        return {
            "results": [
                {
                    "layerId": 0,
                    "layerName": "Maloplošné zvláště chráněné území (MZCHÚ)",
                    "displayFieldName": "KATEGORIE",
                    "value": "NPR",
                    "attributes": {
                        "OBJECTID": "223",
                        "KOD": "2461",
                        "KATEGORIE": "NPR",
                        "NAZEV": "Čertova stěna-Luč",
                        "ROZLOHA_HA": "132,6246",
                        "TYP_OCHRANNEHO_PASMA": "ZAK",
                        "IUCN": "III",
                        "PREKRYV": "0",
                        "POPISEK": "NPR Čertova stěna-Luč",
                        "ID_ISOP": "2242",
                        "URL_USOP": "https://drusop.aopk.gov.cz/ost/chrobjekty/zchru/index.php?MZCHU&SHOW_ONE=1&CIS=2461",
                    },
                }
            ]
        }
    # Besednické Vltavíny I OP (48.790, 14.560) — intentionally distinct from Besednice - Ježkovna & Chlum
    if _near(coords, 48.7900, 14.5600, tol=0.006):
        return {
            "results": [
                {
                    "layerId": 1,
                    "layerName": "Ochranné pásmo MZCHÚ",
                    "displayFieldName": "KATEGORIE",
                    "value": "OP",
                    "attributes": {
                        "OBJECTID": "1790",
                        "KOD": "1790",
                        "KATEGORIE": "OP",
                        "KAT_ZCHU": "PP",
                        "NAZEV": "Besednické Vltavíny I",
                        "ROZL": "15,3624",
                        "URL_USOP": "https://drusop.aopk.gov.cz/ost/chrobjekty/zchru/index.php?MZCHU&SHOW_ONE=1&CIS=1790",
                    },
                }
            ]
        }
    # CHKO Blanský les (48.90, 14.35)
    if _near(coords, 48.9000, 14.3500, tol=0.04):
        return {
            "results": [
                {
                    "layerId": 2,
                    "layerName": "Zonace VZCHÚ",
                    "displayFieldName": "KATEGORIE",
                    "value": "CHKO",
                    "attributes": {
                        "KOD": "31",
                        "KATEGORIE": "CHKO",
                        "ZONA": "III",
                        "NAZEV": "Blanský les",
                        "URL_USOP": "https://drusop.aopk.gov.cz/ost/chrobjekty/zchru/index.php?VZCHU&SHOW_ONE=1&CIS=31",
                    },
                },
                {
                    "layerId": 3,
                    "layerName": "Velkoplošné zvláště chráněné území (VZCHÚ)",
                    "displayFieldName": "KAT",
                    "value": "CHKO",
                    "attributes": {
                        "KOD": "31",
                        "KAT": "CHKO",
                        "NAZEV": "Blanský les",
                        "POPISEK": "CHKO Blanský les",
                        "ROZL": "21961,8145",
                        "URL_USOP": "https://drusop.aopk.gov.cz/ost/chrobjekty/zchru/index.php?VZCHU&SHOW_ONE=1&CIS=31",
                    },
                },
            ]
        }
    # Chlum - Sever and other unprotected areas
    return {"results": []}


def _aopk_query_payload(url: str) -> dict[str, Any]:
    qs = parse_qs(urlsplit(url).query)
    raw_out_fields = qs.get("outFields", [""])[0]
    out_fields = {f.strip().upper() for f in raw_out_fields.split(",") if f.strip()}
    if "KATEGORIE" in out_fields:
        return {"error": {"code": 400, "message": "Failed to execute query."}}

    coords = _parse_lng_lat_from_query(url)
    if _near(coords, 48.6280, 14.2720, tol=0.04):
        return {
            "displayFieldName": "KAT",
            "fieldAliases": {
                "KOD": "KOD",
                "KAT": "KATEGORIE",
                "NAZEV": "NAZEV",
                "ROZL": "ROZLOHA_HA",
                "POPISEK": "POPISEK",
                "URL_USOP": "URL_USOP",
            },
            "features": [
                {
                    "attributes": {
                        "KOD": 2461,
                        "KAT": "NPR",
                        "NAZEV": "Čertova stěna-Luč",
                        "ROZL": 132.6246,
                        "POPISEK": "NPR Čertova stěna-Luč",
                        "URL_USOP": "https://drusop.aopk.gov.cz/ost/chrobjekty/zchru/index.php?MZCHU&SHOW_ONE=1&CIS=2461",
                    }
                }
            ],
        }
    return {"displayFieldName": "KAT", "features": []}


def handle_gis_request(
    url: str,
    method: str = "GET",
    geology_mode: str = "normal",
    fail_hosts: set[str] | None = None,
) -> tuple[int, dict[str, str], bytes] | None:
    """Return (status, headers, body) for Czech GIS or global map endpoints, or None if unmatched."""
    parsed = urlsplit(url)
    host = parsed.hostname or ""
    path = parsed.path
    method_upper = method.upper()
    cors_headers = {"Access-Control-Allow-Origin": "*", "Vary": "Origin"}

    if fail_hosts and any(h in host for h in fail_hosts):
        return 503, {**cors_headers, "Content-Type": "text/plain"}, b"Simulated tile error"

    # 1. ČÚZK ArcGIS (Ortofoto WM, ZTM WM, DMR 5G)
    if "ags.cuzk.gov.cz" in host:
        if "ORTOFOTO_WM" in path:
            z = _extract_zoom(url)
            if z is not None and (z <= 5 or z >= 21):
                return 404, {**cors_headers, "Content-Type": "application/json"}, b'{"error":{"code":404}}'
            if z is not None and z <= 10:
                return 200, {**cors_headers, "Content-Type": "image/png"}, PNG_256_ORTOFOTO
            return 200, {**cors_headers, "Content-Type": "image/jpeg"}, JPEG_TILE_BYTES
        if "ZTM_WM" in path:
            z = _extract_zoom(url)
            if z is not None and z >= 20:
                return 404, {**cors_headers, "Content-Type": "application/json"}, b'{"error":{"code":404}}'
            return 200, {**cors_headers, "Content-Type": "image/jpeg"}, JPEG_TILE_BYTES
        if "dmr5g" in path:
            path_l = path.lower()
            if "wmts" in path_l or "wmtscapabilities" in path_l or "getcapabilities" in parsed.query.lower():
                return (
                    400,
                    {**cors_headers, "Content-Type": "application/json; charset=utf-8"},
                    b'{"error":{"code":400,"message":"WMTS not supported for dmr5g"}}',
                )
            return 200, {**cors_headers, "Content-Type": "image/png"}, PNG_256_DMR5G_GRAY

    # 2. ČGS Geologie (GEOCR50_mobil / geologicka_mapa50)
    if "mapy.geology.cz" in host:
        if "/identify" in path or "GetFeatureInfo" in parsed.query:
            body = json.dumps(_cgs_identify_payload(url, geology_mode), ensure_ascii=False).encode("utf-8")
            return 200, {**cors_headers, "Content-Type": "application/json; charset=utf-8"}, body
        return 200, {**cors_headers, "Content-Type": "image/png"}, PNG_256_GEOLOGY

    # 3. AOPK Chráněná území (ChranUzemi)
    if "gis.nature.cz" in host:
        if "/identify" in path or "GetFeatureInfo" in parsed.query:
            body = json.dumps(_aopk_identify_payload(url), ensure_ascii=False).encode("utf-8")
            return 200, {**cors_headers, "Content-Type": "application/json; charset=utf-8"}, body
        if "/query" in path:
            payload = _aopk_query_payload(url)
            status = 400 if "error" in payload else 200
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            return status, {**cors_headers, "Content-Type": "application/json; charset=utf-8"}, body
        return 200, {**cors_headers, "Content-Type": "image/png"}, PNG_256_AOPK

    # 4. ČÚZK Katastr (WMS & WMTS)
    if "services.cuzk.gov.cz" in host:
        if "local-km-wmts-google" in path:
            if method_upper == "HEAD":
                return 405, {**cors_headers, "Content-Type": "text/plain"}, b"Method Not Allowed"
            z = _extract_zoom(url)
            if z is not None and z <= 16:
                return 200, {**cors_headers, "Content-Type": "text/html; charset=utf-8"}, CUZK_KM_WMTS_PLACEHOLDER_HTML
            return 200, {**cors_headers, "Content-Type": "image/png"}, PNG_256_KATASTR
        if "local-km-wms.asp" in path or "cuzk" in path.lower():
            return 200, {**cors_headers, "Content-Type": "image/png"}, PNG_256_KATASTR

    # 5. MZe LPIS (eagri.cz / mze.gov.cz)
    if "mze.gov.cz" in host or "eagri.cz" in host:
        return (
            200,
            {
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "no-store",
                "Content-Type": "image/png",
            },
            PNG_256_LPIS,
        )

    # 6. Standard XYZ map tiles (OSM, Esri Sat, OpenTopoMap)
    if "tile.openstreetmap.org" in host:
        return 200, {**cors_headers, "Content-Type": "image/png"}, PNG_256_OSM
    if "server.arcgisonline.com" in host or "arcgisonline.com" in host:
        return 200, {**cors_headers, "Content-Type": "image/jpeg"}, JPEG_TILE_BYTES
    if "opentopomap.org" in host:
        return 200, {**cors_headers, "Content-Type": "image/png"}, PNG_256_TOPO

    return None


def handle_webdav_request(
    url: str,
    method: str,
    body_bytes: bytes | None,
    store: dict[str, bytes],
    status_override: int | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Stateful in-memory WebDAV server mock for Item 31 cloud sync E2E tests."""
    cors_headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, PUT, HEAD, OPTIONS, PROPFIND, DELETE",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, Depth",
    }
    method_upper = method.upper()
    if method_upper == "OPTIONS":
        return 204, cors_headers, b""

    if status_override is not None:
        return status_override, {**cors_headers, "Content-Type": "text/plain"}, b"WebDAV simulated error"

    key = urlsplit(url).path or "/backup.zip"
    if method_upper == "PUT":
        existed = key in store
        store[key] = body_bytes or b""
        return (204 if existed else 201), {**cors_headers, "ETag": f'"{len(store[key])}"'}, b""
    if method_upper in ("GET", "HEAD"):
        if key not in store:
            return 404, {**cors_headers, "Content-Type": "text/plain"}, b"Not Found"
        data = store[key]
        ctype = "application/zip" if key.endswith(".zip") else "application/json"
        return 200, {**cors_headers, "Content-Type": ctype}, (b"" if method_upper == "HEAD" else data)
    if method_upper == "DELETE":
        store.pop(key, None)
        return 204, cors_headers, b""
    if method_upper == "PROPFIND":
        return 207, {**cors_headers, "Content-Type": "application/xml"}, b"<multistatus/>"
    return 405, cors_headers, b"Method Not Allowed"

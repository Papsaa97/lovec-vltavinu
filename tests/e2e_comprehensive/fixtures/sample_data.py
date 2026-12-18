"""Sample specimen images, GPX 1.1 strings, v3/v4 JSON backups, ZIP helpers, and Czech site fixtures."""

from __future__ import annotations

import base64
import io
import json
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

# Valid 4x4 images verified with distinct sizes (631 B / 634 B / 78 B) and valid magic headers
EMERALD_JPG_B64 = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAEAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwAoooqj+fz/2Q=="

AMBER_JPG_B64 = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAEAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDvqKKK/nI/WD//2Q=="

SKY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVR4nGMkajn+nwEJMDGgAcICAJYpAlQfbhMIAAAAAElFTkSuQmCC"

EMERALD_JPG = base64.b64decode(EMERALD_JPG_B64)
AMBER_JPG = base64.b64decode(AMBER_JPG_B64)
SKY_PNG = base64.b64decode(SKY_PNG_B64)

EMERALD_DATA_URL = f"data:image/jpeg;base64,{EMERALD_JPG_B64}"
AMBER_DATA_URL = f"data:image/jpeg;base64,{AMBER_JPG_B64}"
SKY_DATA_URL = f"data:image/png;base64,{SKY_PNG_B64}"


def make_upload_file(name: str, data: bytes, mime_type: str) -> dict[str, Any]:
    """Create an in-memory Playwright set_input_files payload without touching disk."""
    return {"name": name, "mimeType": mime_type, "buffer": data}


# Valid GPX 1.1 with <wpt>, <rte>, <trk> and Czech diacritics + XML entities
VALID_MULTI_GPX = """<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Mapy.cz">
  <metadata><name>Terénní trasa &amp; body</name></metadata>
  <wpt lat="48.81812" lon="14.56215">
    <ele>482</ele>
    <time>2026-10-15T09:15:00Z</time>
    <name>Ježek Chlum &amp; okolí</name>
    <desc>Omytý po dešti (12.5g)</desc>
  </wpt>
  <wpt lat='48.79450' lon='14.55300'>
    <name>Besednice &lt;bod&gt;</name>
    <desc>Slínky</desc>
  </wpt>
  <rte>
    <name>Plánovaná trasa Vrábče</name>
    <rtept lat="48.9120" lon="14.3750"><name>Start</name></rtept>
    <rtept lat="48.9135" lon="14.3768"><name>Pole</name></rtept>
    <rtept lat="48.9150" lon="14.3782"><name>Konec</name></rtept>
  </rte>
  <trk>
    <name>Výprava Besednice &lt;pole&gt;</name>
    <trkseg>
      <trkpt lat="48.7945" lon="14.5530"><ele>510</ele><time>2026-10-15T10:00:00Z</time></trkpt>
      <trkpt lat="48.7955" lon="14.5535"><ele>512</ele><time>2026-10-15T10:05:00Z</time></trkpt>
      <trkpt lat="48.7965" lon="14.5540"><ele>515</ele><time>2026-10-15T10:10:00Z</time></trkpt>
    </trkseg>
  </trk>
</gpx>
"""

MALFORMED_GPX_HTML = "<html><body>404 Not Found</body></html>"
MALFORMED_GPX_EMPTY = '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1"></gpx>'
MALFORMED_GPX_ONE_POINT_TRACK = (
    '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">'
    '<trk><name>1pt</name><trkseg><trkpt lat="48.8" lon="14.5"/></trkseg></trk></gpx>'
)
MALFORMED_GPX_BAD_COORDS = (
    '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">'
    '<wpt lat="95.0" lon="14.5"><name>BadLat</name></wpt>'
    '<wpt lat="abc" lon="14.5"><name>NaN</name></wpt></gpx>'
)
XSS_GPX = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">'
    '<wpt lat="48.8200" lon="14.5600">'
    '<name>&lt;script&gt;window.__xss=1;alert(1)&lt;/script&gt;</name>'
    '<desc>&lt;img src=x onerror="window.__xss=2"&gt;</desc>'
    '</wpt></gpx>'
)

MALFORMED_GPX_CASES = {
    "html_garbage": MALFORMED_GPX_HTML,
    "empty_gpx": MALFORMED_GPX_EMPTY,
    "one_point_track": MALFORMED_GPX_ONE_POINT_TRACK,
    "bad_coords": MALFORMED_GPX_BAD_COORDS,
    "xss_entity": XSS_GPX,
}


def build_v3_backup_obj(
    find_id: int = 1700000001000,
    track_id: int = 1700000002000,
    include_unsafe_image: bool = False,
) -> dict[str, Any]:
    """Build a valid v3 JSON backup object."""
    finds: list[dict[str, Any]] = [
        {
            "id": find_id,
            "date": "15.10.2026",
            "lat": 48.81812,
            "lng": 14.56215,
            "accuracy": 7,
            "customName": "Vzorový v3 ježek",
            "weight": "12.4",
            "state": "Celotvar",
            "color": "Lahvově zelená",
            "shape": "Kapka",
            "note": "Klasický nález po dešti",
            "nearestSite": "Chlum - Sever",
            "hasPhoto": True,
            "image": EMERALD_DATA_URL,
        }
    ]
    if include_unsafe_image:
        finds.append(
            {
                "id": find_id,
                "date": "15.10.2026",
                "lat": 48.819,
                "lng": 14.563,
                "customName": "Externí obrázek",
                "weight": "5.0",
                "image": "https://evil.example/x.png",
            }
        )
    return {
        "app": "lovec-vltavinu",
        "version": 3,
        "exportedAt": "2026-10-15T12:00:00.000Z",
        "sites": [
            {
                "name": "Testovací lokalita v3",
                "lat": 48.9,
                "lng": 14.5,
                "type": "safe",
                "risks": "Žádné",
            }
        ],
        "finds": finds,
        "tracks": [
            {
                "id": track_id,
                "name": "Výprava – Chlum - Sever",
                "date": "15.10.2026",
                "startedAt": track_id,
                "endedAt": track_id + 900_000,
                "durationSec": 900,
                "distanceM": 1250,
                "nearestSite": "Chlum - Sever",
                "findsCount": 1,
                "visibleOnMap": True,
                "points": [
                    [48.8180, 14.5620, track_id],
                    [48.8190, 14.5625, track_id + 450_000],
                    [48.8200, 14.5630, track_id + 900_000],
                ],
            }
        ],
    }


def build_v4_backup_obj(
    find_id: int = 1710000001000,
    track_id: int = 1710000002000,
    polygon_id: int = 1710000003000,
) -> dict[str, Any]:
    """Build a valid v4 JSON backup object with privateSites, siteMeta, extended finds, tracks & polygons."""
    photo_id_1 = f"{find_id}_p1"
    photo_id_2 = f"{find_id}_p2"
    return {
        "app": "lovec-vltavinu",
        "version": 4,
        "exportedAt": "2026-11-10T10:00:00.000Z",
        "privateSites": [
            {
                "id": "priv_test_1",
                "name": "Soukromé pole Věžovatá",
                "short": "Věžovatá tajná",
                "lat": 48.781,
                "lng": 14.421,
                "type": "safe",
                "isPrivate": True,
                "desc": "Soukromý záznam bez veřejného sdílení",
            }
        ],
        "siteMeta": {
            "chlum-sever": {
                "fieldStatus": "Zoráno",
                "rating": 5,
                "visits": [
                    {
                        "id": 1710000000500,
                        "date": "2026-11-09",
                        "status": "Zoráno",
                        "rating": 5,
                        "note": "Čerstvě zorané po dešti",
                    }
                ],
            }
        },
        "finds": [
            {
                "id": find_id,
                "date": "10.11.2026",
                "lat": 48.81812,
                "lng": 14.56215,
                "accuracy": 5,
                "customName": "Importovaný v4 kus",
                "weight": "16.8",
                "state": "100% celotvar",
                "color": "Lahvově zelená",
                "shape": "Ježek",
                "note": "Výrazná skulptace z Věžovaté Pláně",
                "nearestSite": "Chlum - Sever",
                "trackId": track_id,
                "needsDetails": False,
                "lengthMm": 34.5,
                "widthMm": 21.0,
                "thicknessMm": 12.2,
                "damageGrade": "100% celotvar",
                "tags": ["Ježek", "Muzejní"],
                "hasPhoto": True,
                "photos": [
                    {"photoId": photo_id_1, "role": "Na místě (in situ)", "createdAt": find_id},
                    {"photoId": photo_id_2, "role": "Proti světlu", "createdAt": find_id + 1000},
                ],
                "updatedAt": find_id + 2000,
            }
        ],
        "tracks": [
            {
                "id": track_id,
                "name": "Výprava Chlum – Import",
                "date": "10.11.2026",
                "startedAt": track_id,
                "endedAt": track_id + 1800_000,
                "durationSec": 1800,
                "distanceM": 2400,
                "nearestSite": "Chlum - Sever",
                "findsCount": 1,
                "visibleOnMap": True,
                "source": "gps",
                "swathWidthM": 4,
                "points": [
                    [48.8180, 14.5620, track_id],
                    [48.8195, 14.5635, track_id + 900_000],
                    [48.8210, 14.5650, track_id + 1800_000],
                ],
            }
        ],
        "polygons": [
            {
                "id": polygon_id,
                "name": "Horní díl pole",
                "category": "Oblíbené pole",
                "color": "#10b981",
                "note": "Kamenitá hrana",
                "points": [
                    [48.8180, 14.5610],
                    [48.8190, 14.5610],
                    [48.8190, 14.5630],
                    [48.8180, 14.5630],
                ],
                "areaM2": 16200,
                "visibleOnMap": True,
                "createdAt": polygon_id,
                "updatedAt": polygon_id,
            }
        ],
    }


HISTORICAL_PDF_BACKUP_JSON = json.dumps(
    {
        "regions": {"jizni_cechy": {"title": "JČ"}},
        "sites": [
            {
                "name": "Ukázka PDF",
                "lat": 48.945,
                "lng": 14.452,
                "type": "safe",
                "depth": "Ornice 0-30 cm",
            }
        ],
    },
    ensure_ascii=False,
)

FLAT_FINDS_ARRAY_JSON = json.dumps(
    [
        {
            "id": 1700000000123,
            "date": "24.11.2025",
            "customName": "Plochý záznam",
            "note": "Ježek",
            "lat": 48.8,
            "lng": 14.55,
            "image": None,
        }
    ],
    ensure_ascii=False,
)

CORRUPT_BROKEN_JSON = "{broken json"
EMPTY_ARRAY_JSON = "[]"
EMPTY_FINDS_OBJECT_JSON = '{"finds":[]}'
ALL_CORRUPT_FINDS_JSON = '{"finds":[{"lat":null,"lng":14},{"lat":999,"lng":14},{"foo":"bar"}]}'
ALL_CORRUPT_TRACKS_JSON = '{"tracks":[{"name":"One point","points":[[48.8,14.5]]}]}'

XSS_AND_CSV_INJECTION_BACKUP_JSON = json.dumps(
    {
        "app": "lovec-vltavinu",
        "version": 4,
        "finds": [
            {
                "id": 1715000000001,
                "date": "11.11.2026",
                "lat": 48.818,
                "lng": 14.562,
                "customName": '=CMD("calc") <img src=x onerror="window.__xss=3">',
                "weight": "9.5",
                "note": '+1+1; "uvozovky"\n@SUM(A1:A2)',
                "nearestSite": "Chlum - Sever",
                "hasPhoto": False,
            }
        ],
    },
    ensure_ascii=False,
)


def build_test_zip(
    backup_obj: dict[str, Any],
    photos: dict[str, bytes] | None = None,
    tracks_gpx: dict[str, str] | None = None,
) -> bytes:
    """Build a valid Lovec Vltavinu .zip backup using ZIP_DEFLATED for JSON/GPX and ZIP_STORED for photos."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w") as zf:
        zf.writestr(
            "data.json",
            json.dumps(backup_obj, ensure_ascii=False, indent=2).encode("utf-8"),
            compress_type=zipfile.ZIP_DEFLATED,
        )
        if photos:
            for photo_name, raw_bytes in photos.items():
                rel_name = photo_name if photo_name.startswith("photos/") else f"photos/{photo_name}"
                zf.writestr(rel_name, raw_bytes, compress_type=zipfile.ZIP_STORED)
        if tracks_gpx:
            for track_name, gpx_xml in tracks_gpx.items():
                rel_name = track_name if track_name.startswith("tracks/") else f"tracks/{track_name}"
                zf.writestr(
                    rel_name,
                    gpx_xml.encode("utf-8"),
                    compress_type=zipfile.ZIP_DEFLATED,
                )
    return buf.getvalue()


def inspect_zip_bytes(raw_bytes: bytes) -> dict[str, Any]:
    """Verify ZIP CRC integrity and parse data.json, photos/*, and tracks/*.gpx."""
    buf = io.BytesIO(raw_bytes)
    with zipfile.ZipFile(buf, mode="r") as zf:
        bad_file = zf.testzip()
        if bad_file is not None:
            raise AssertionError(f"ZIP CRC failure on member: {bad_file}")
        names = zf.namelist()
        if "data.json" not in names:
            raise AssertionError(f"Missing data.json in ZIP; members={names}")
        data_json = json.loads(zf.read("data.json").decode("utf-8"))
        photos: dict[str, bytes] = {}
        tracks: dict[str, ET.Element] = {}
        tracks_xml: dict[str, str] = {}
        for name in names:
            if name.startswith("photos/") and not name.endswith("/"):
                photos[name] = zf.read(name)
            elif name.startswith("tracks/") and name.endswith(".gpx"):
                xml_str = zf.read(name).decode("utf-8")
                tracks_xml[name] = xml_str
                tracks[name] = ET.fromstring(xml_str)
        return {
            "names": names,
            "data": data_json,
            "photos": photos,
            "tracks": tracks,
            "tracks_xml": tracks_xml,
        }


CZECH_SITE_FIXTURES = {
    "chlum": {"name": "Chlum - Sever", "lat": 48.818, "lng": 14.562, "type": "safe"},
    "besednice": {"name": "Besednice - Ježkovna", "lat": 48.7945, "lng": 14.553, "type": "danger"},
    "certova_stena": {"name": "Čertova Stěna", "lat": 48.63, "lng": 14.27, "type": "danger", "risks": "NPR Zákaz!"},
    "vrabce": {"name": "Vrábče - Nová Hospoda", "lat": 48.912, "lng": 14.375, "type": "west"},
    "radomilice": {"name": "Radomilice", "lat": 49.135, "lng": 14.255, "type": "rare"},
    "slavice": {"name": "Slavice", "lat": 49.202, "lng": 15.895, "type": "moravia"},
}

DIACRITIC_SEARCH_CASES = [
    {"query": "certova stena", "expected": "Čertova Stěna", "min_hits": 1, "max_hits": 1},
    {"query": "vrabce", "expected": "Vrábče - Nová Hospoda", "min_hits": 2, "max_hits": 5},
    {"query": "jezkovna", "expected": "Besednice - Ježkovna", "min_hits": 1, "max_hits": 2},
    {"query": "zumberk", "expected": "Žumberk", "min_hits": 1, "max_hits": 1},
    {"query": "cizkrajice", "expected": "Čížkrajice", "min_hits": 1, "max_hits": 1},
    {"query": "reznovice", "expected": "Řeznovice", "min_hits": 1, "max_hits": 1},
    {"query": "stepanovice", "expected": "Štěpánovice", "min_hits": 1, "max_hits": 1},
    {"query": "trhovych svinu", "expected": "Slavče u Trhových Svinů", "min_hits": 1, "max_hits": 1},
    {"query": "vezovata", "expected": "Věžovatá Pláně", "min_hits": 1, "max_hits": 1},
]

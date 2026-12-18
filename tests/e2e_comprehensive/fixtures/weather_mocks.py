"""Deterministic Open-Meteo API v1/forecast mocks matching single-object and N-array schemas."""

from __future__ import annotations

import json
import math
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit

CANONICAL_REGIONS: list[dict[str, Any]] = [
    {"key": "besednice", "label": "Besednicko", "lat": 48.7945, "lng": 14.5530, "rain72h": 18.0},
    {"key": "chlum", "label": "Chlumsko", "lat": 48.8180, "lng": 14.5620, "rain72h": 12.6},
    {"key": "west", "label": "Západ (Vrábče)", "lat": 48.9120, "lng": 14.3750, "rain72h": 4.2},
    {"key": "moravia", "label": "Morava", "lat": 49.2020, "lng": 15.8950, "rain72h": 1.0},
    {"key": "rare", "label": "Vodňansko", "lat": 49.1350, "lng": 14.2550, "rain72h": 0.0},
]

WEATHER_SCENARIOS = {
    "5_region_ranked",
    "ideal_after_rain",
    "frost_risk",
    "raining_now",
    "dry_upcoming",
    "dry",
    "minimal_v3_compat",
    "error_500",
}


def _nearest_region(lat: float, lng: float) -> dict[str, Any]:
    best = CANONICAL_REGIONS[0]
    best_dist = math.inf
    for reg in CANONICAL_REGIONS:
        d = (lat - reg["lat"]) ** 2 + (lng - reg["lng"]) ** 2
        if d < best_dist:
            best_dist = d
            best = reg
    return best


def _build_single_forecast(
    lat: float,
    lng: float,
    mode: str = "ideal_after_rain",
    now: datetime | None = None,
) -> dict[str, Any]:
    ref_now = now or datetime.now()
    now_hour = ref_now.replace(minute=0, second=0, microsecond=0)
    base_hour = now_hour - timedelta(hours=72)
    times = [(base_hour + timedelta(hours=i)).strftime("%Y-%m-%dT%H:00") for i in range(120)]

    # Default arrays: 120 hourly slots; index 72 == now_hour
    precip = [0.0] * 120
    temp_2m = [11.5] * 120
    soil_temp = [7.4] * 120
    sunshine_s = [0.0] * 120
    current_temp = 13.8
    current_rain = 0.0

    if mode == "5_region_ranked":
        reg = _nearest_region(lat, lng)
        target_72h = reg["rain72h"]
        if target_72h > 0:
            # Spread evenly over 10 hours inside [52..61] (within past 24h)
            per_h = round(target_72h / 10.0, 2)
            for idx in range(52, 62):
                precip[idx] = per_h
            # Adjust last slot so exact sum matches target_72h
            current_sum = round(sum(precip[1:73]), 2)
            precip[61] = round(precip[61] + (target_72h - current_sum), 2)
        for idx in range(68, 73):
            sunshine_s[idx] = 2400.0
    elif mode == "ideal_after_rain":
        # 14.4 mm across hours 53..64, dry right now, warm soil, high sunshine
        for idx in range(53, 65):
            precip[idx] = 1.2
        for idx in range(68, 73):
            sunshine_s[idx] = 3600.0
        current_temp = 14.2
    elif mode == "frost_risk":
        # Rain occurred, but 24h soil & air temperature dropped below freezing
        for idx in range(50, 58):
            precip[idx] = 1.2
        for idx in range(60, 73):
            soil_temp[idx] = -2.4
            temp_2m[idx] = -3.1
        for idx in range(69, 73):
            sunshine_s[idx] = 1200.0
        current_temp = -1.5
    elif mode == "raining_now":
        current_rain = 3.2
        precip[70] = 1.8
        precip[71] = 2.4
        precip[72] = 3.2
        current_temp = 9.4
        soil_temp = [6.8] * 120
    elif mode == "dry_upcoming":
        precip[20] = 0.3
        for idx in range(76, 84):
            precip[idx] = 1.1  # 8.8 mm forecast in next 24h
        for idx in range(68, 73):
            sunshine_s[idx] = 3000.0
        current_temp = 16.0
    elif mode == "dry":
        for idx in range(68, 73):
            sunshine_s[idx] = 3200.0
        current_temp = 18.5
    elif mode == "minimal_v3_compat":
        for idx in range(52, 61):
            precip[idx] = 1.4
        return {
            "latitude": round(lat, 4),
            "longitude": round(lng, 4),
            "utc_offset_seconds": 3600,
            "timezone": "Europe/Prague",
            "timezone_abbreviation": "GMT+1",
            "current": {
                "time": ref_now.strftime("%Y-%m-%dT%H:%M"),
                "temperature_2m": 14.6,
                "precipitation": 0.0,
            },
            "hourly": {
                "time": times,
                "precipitation": precip,
            },
        }

    daily_dates = [(now_hour.date() - timedelta(days=3 - d)).strftime("%Y-%m-%d") for d in range(5)]
    daily_sunrises = []
    daily_sunsets = []
    for d in range(5):
        day_base = now_hour + timedelta(days=d - 3)
        if d == 3:
            # Anchor today's sunrise in past and sunset exactly +2h 15m 30s ahead
            sr = ref_now - timedelta(hours=6)
            ss = ref_now + timedelta(hours=2, minutes=15, seconds=30)
        else:
            sr = day_base.replace(hour=7, minute=30)
            ss = day_base.replace(hour=16, minute=15)
        daily_sunrises.append(sr.strftime("%Y-%m-%dT%H:%M"))
        daily_sunsets.append(ss.strftime("%Y-%m-%dT%H:%M"))

    today_sunshine = round(sum(sunshine_s[49:73]), 2)
    return {
        "latitude": round(lat, 4),
        "longitude": round(lng, 4),
        "generationtime_ms": 0.45,
        "utc_offset_seconds": 3600,
        "timezone": "Europe/Prague",
        "timezone_abbreviation": "GMT+1",
        "elevation": 510.0,
        "current_units": {
            "time": "iso8601",
            "interval": "seconds",
            "temperature_2m": "°C",
            "precipitation": "mm",
        },
        "current": {
            "time": ref_now.strftime("%Y-%m-%dT%H:%M"),
            "interval": 900,
            "temperature_2m": current_temp,
            "precipitation": current_rain,
        },
        "hourly_units": {
            "time": "iso8601",
            "precipitation": "mm",
            "temperature_2m": "°C",
            "soil_temperature_0cm": "°C",
            "soil_temperature_0_to_7cm": "°C",
            "sunshine_duration": "s",
        },
        "hourly": {
            "time": times,
            "precipitation": precip,
            "temperature_2m": temp_2m,
            "soil_temperature_0cm": soil_temp,
            "soil_temperature_0_to_7cm": list(soil_temp),
            "sunshine_duration": sunshine_s,
        },
        "daily_units": {
            "time": "iso8601",
            "sunrise": "iso8601",
            "sunset": "iso8601",
            "sunshine_duration": "s",
        },
        "daily": {
            "time": daily_dates,
            "sunrise": daily_sunrises,
            "sunset": daily_sunsets,
            "sunshine_duration": [3600.0, 7200.0, 10800.0, today_sunshine, 5400.0],
        },
    }


def build_open_meteo_response(url: str, mode: str = "5_region_ranked") -> tuple[int, dict[str, str], bytes]:
    """Generate HTTP (status, headers, body) matching Open-Meteo single vs multi-coord schema."""
    headers = {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": "application/json; charset=utf-8",
    }
    if mode == "error_500":
        body = json.dumps({"error": True, "reason": "Simulated Open-Meteo 500 error"}).encode("utf-8")
        return 500, headers, body

    qs = parse_qs(urlsplit(url).query)
    raw_lats = qs.get("latitude", ["48.818"])[0]
    raw_lngs = qs.get("longitude", ["14.562"])[0]

    lat_parts = [p.strip() for p in raw_lats.split(",") if p.strip()]
    lng_parts = [p.strip() for p in raw_lngs.split(",") if p.strip()]

    try:
        now = datetime.now()
        if len(lat_parts) <= 1:
            lat = float(lat_parts[0]) if lat_parts else 48.818
            lng = float(lng_parts[0]) if lng_parts else 14.562
            if not (math.isfinite(lat) and math.isfinite(lng) and -90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
                raise ValueError("Invalid coordinate")
            single_mode = "ideal_after_rain" if mode == "5_region_ranked" else mode
            # If testing single site in 5_region_ranked, still match ideal unless specific single mode set
            payload = _build_single_forecast(lat, lng, mode=single_mode, now=now)
            return 200, headers, json.dumps(payload, ensure_ascii=False).encode("utf-8")

        items: list[dict[str, Any]] = []
        for idx, lat_str in enumerate(lat_parts):
            lat = float(lat_str)
            lng = float(lng_parts[idx]) if idx < len(lng_parts) else 14.562
            if not (math.isfinite(lat) and math.isfinite(lng) and -90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
                raise ValueError("Invalid coordinate")
            entry = _build_single_forecast(lat, lng, mode=mode, now=now)
            if idx > 0:
                entry["location_id"] = idx
            items.append(entry)
        return 200, headers, json.dumps(items, ensure_ascii=False).encode("utf-8")
    except ValueError:
        err_headers = {
            "Access-Control-Allow-Origin": "*",
            "Content-Type": "application/json",
        }
        return 400, err_headers, json.dumps({"error": True, "reason": "Invalid coordinate"}).encode("utf-8")

#!/usr/bin/env python3
"""Launch Dashboard bridge.

Connects to the ground station's TCP telemetry stream (Wi-Fi AP ``RocketGS``,
``192.168.71.1:5005``) or reads its USB serial telemetry mirror, parses each
CSV line, and relays it to browsers as Server-Sent Events while serving the
built shadcn/ui dashboard from ``dist/`` (source in ``web/``).

No third-party packages: Python 3.9+ standard library only.

Usage (launch laptop joined to the RocketGS Wi-Fi)::

    python dashboard.py                       # live ground station
    python dashboard.py --demo                # synthetic flight, no hardware
    python dashboard.py --replay flight.csv   # replay a recorded CSV log
    python dashboard.py --record launch.csv   # also save everything to CSV

Then open http://localhost:8080/ (opened automatically unless --no-browser).
"""

from __future__ import annotations

import argparse
import json
import math
import queue
import re
from wire import PREFIX
import mission
import sqlite3
import socket
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from pad_radio import PadLink, read_key

ROOT = Path(__file__).resolve().parent
DIST_DIR = ROOT / "dist"                      # built shadcn/ui dashboard (web/ -> vite build)
DIST_INDEX = DIST_DIR / "index.html"
DIST_ASSETS = DIST_DIR / "assets"
ASSET_MIME = {
    "js": "text/javascript; charset=utf-8",
    "css": "text/css; charset=utf-8",
    "woff2": "font/woff2",
    "svg": "image/svg+xml",
    "png": "image/png",
    "ico": "image/x-icon",
    "json": "application/json",
    "map": "application/json",
}

STATE_NAMES = ["IDLE", "ARMED", "BURN", "COAST", "DESCENT", "LANDED"]

# Recorded / replayed CSV file header (files written by --record include it).
CSV_HEADER = (
    "uptime_s,flight_state,battery_mv,vbus_mv,battery_percent,alt_m,peak_m,accel_g,"
    "baro_m,temp_c,press_hpa,gps_fix,gps_sats,gps_view,lat,lon,gps_alt_m,vsys_mv,"
    "imu_ok,bme_ok,pmu_ok,lora_ok,enc_count,motor_on,roll_deg,pitch_deg,yaw_deg,"
    "rssi_dbm,snr_db\n"
)

# Optional per-record keys carried through the telemetry JSON (None = absent).
SENSOR_KEYS = (
    "baro_m", "temp_c", "press_hpa", "gps_fix", "gps_sats", "gps_view",
    "lat", "lon", "gps_alt_m", "vsys_mv", "imu_ok", "bme_ok", "pmu_ok",
    "lora_ok", "enc_count", "motor_on",
)
ATTITUDE_KEYS = ("roll_deg", "pitch_deg", "yaw_deg")
LINK_KEYS = ("rssi_dbm", "snr_db")


def _blank_record(now_ms: int) -> dict:
    rec: dict = {
        "type": "telemetry",
        "t": now_ms,
        "flight_state": 0,
        "battery_mv": None,
        "vbus_mv": None,
        "battery_percent": None,
        "alt_m": None,
        "peak_m": None,
        "accel_g": None,
        "uptime_s": None,
    }
    for key in SENSOR_KEYS + ATTITUDE_KEYS + LINK_KEYS:
        rec[key] = None
    return rec


# --------------------------------------------------------------------------
# Telemetry parsing / formatting
# --------------------------------------------------------------------------
def parse_fast_line(line: str, now_ms: int | None = None) -> dict | None:
    """Parse the ground station's high-rate compact line.

    Emitted for the flight computer's 17-byte binary frames (50 Hz)::

        $F,<uptime_ms>,<state>,<alt_m>,<peak_m>,<accel_g>,<roll>,<pitch>,<yaw>,<rssi_dbm>,<snr_db>,<flags>

    Returns only the fields carried by the fast frame (the caller overlays them
    on the last full telemetry record), or ``None`` if the line is malformed.
    ``flags`` bit0 = IMU ok, bits1-2 = GPS fix, bit4 = LoRa ok, bit5 = idle.
    """
    if now_ms is None:
        now_ms = int(time.time() * 1000)
    parts = [p.strip() for p in line.strip().split(",")]
    v2 = parts[0] == PREFIX
    if (v2 and len(parts) != 13) or (not v2 and (len(parts) < 12 or parts[0] != "$F")):
        return None
    try:
        uptime_ms = float(parts[1])
        flight_state = int(float(parts[2]))
        if flight_state != float(parts[2]):
            return None
        alt = float(parts[3])
        peak = float(parts[4])
        accel = float(parts[5])
        roll = float(parts[6])
        pitch = float(parts[7])
        yaw = float(parts[8])
        rssi = float(parts[9])
        snr = float(parts[10])
        flags = int(parts[11]) if v2 else int(round(float(parts[11])))
        if v2:
            seq = int(parts[12])
            if not (0 <= seq <= 65535 and 0 <= flags <= 255 and
                    0 <= uptime_ms <= 4294967295 and uptime_ms.is_integer() and
                    all(abs(a) <= 180 for a in (roll, pitch, yaw))):
                return None
    except (ValueError, OverflowError):
        return None
    if not 0 <= flight_state <= 5 or not math.isfinite(uptime_ms):
        return None
    return {
        "type": "telemetry",
        "t": now_ms,
        "flight_state": flight_state,
        "uptime_s": round(uptime_ms / 1000.0, 3),
        "alt_m": round(alt, 2) if math.isfinite(alt) else None,
        "peak_m": round(peak, 2) if math.isfinite(peak) else None,
        "accel_g": round(accel, 3) if math.isfinite(accel) else None,
        "roll_deg": round(roll, 1) if math.isfinite(roll) else None,
        "pitch_deg": round(pitch, 1) if math.isfinite(pitch) else None,
        "yaw_deg": round(yaw, 1) if math.isfinite(yaw) else None,
        "rssi_dbm": round(rssi, 1) if math.isfinite(rssi) else None,
        "snr_db": round(snr, 2) if math.isfinite(snr) else None,
        **({"sequence": seq, "simulated": bool(flags & 64)} if v2 else {}),
        "imu_ok": bool(flags & 0x01),
        "gps_fix": (flags >> 1) & 0x03,
        "lora_ok": bool(flags & 0x10),
    }


class GroundFeed:
    """Carry slower sensors for at most three seconds within one connection."""

    def __init__(self) -> None:
        self.full = None
        self.last_v2 = None
        self.version = None
        self.pending = []

    def receive(self, hub, text):
        if text.startswith(("$V,", "$F,", "$F2,")) or text[:1].isdigit():
            self.pending = (self.pending + [(time.time_ns()//1000000, text[:512])])[-8:]
        rec = self.parse(text)
        if rec is not None:
            hub.publish(rec, self.pending)
            self.pending = []

    def parse(self, text: str, now_ms: int | None = None) -> dict | None:
        meta = re.fullmatch(r"\$V,(gs-[0-9]+),(fc-[0-9]+|unknown),(LIVE|SIM|UNKNOWN)(?:,(local|[a-f0-9]{12}),(local|[a-f0-9]{12}))?", text.strip())
        if meta:
            self.version = meta.groups()
            return None
        if not text.strip().startswith(("$F,", PREFIX + ",")):
            rec = parse_telemetry_line(text, now_ms)
            if rec is not None:
                if self.version:
                    gs, fc, mode, station, controller = self.version
                    rec.update(station_build=station, flight_build=controller)
                    self.version = None
                    rec.update(station_version=gs, flight_version=fc)
                    if mode != "UNKNOWN":
                        rec["simulated"] = mode == "SIM"
                rec["sensor_age_ms"] = 0
                self.full = rec
                if self.last_v2 is not None and 0 <= rec["t"] - self.last_v2 < 1000:
                    return None
            return rec
        fast = parse_fast_line(text, now_ms)
        if fast is None:
            return None
        if self.full is not None:
            age = fast["t"] - self.full["t"]
            uptime = self.full.get("uptime_s")
            if not 0 <= age < 3000 or (uptime is not None and fast["uptime_s"] < uptime - 1.5):
                self.full = None
        if "sequence" in fast:
            self.last_v2 = fast["t"]
            return {**(self.full or _blank_record(fast["t"])), **fast, "sensor_age_ms": age if self.full else None}
        # Compact angles are rounded degrees cast to signed int8 by FlightComputerSim.
        # For ambiguous bytes, anchor the branch to a recent full precision frame.
        for key in ATTITUDE_KEYS:
            value = fast.get(key)
            if value is None or abs(value) < 76 or not -128 <= value <= 127:
                continue
            anchor = self.full.get(key) if self.full else None
            if anchor is None or not 0 <= fast["t"] - self.full["t"] < 1000:
                fast[key] = None
                continue
            other = value - math.copysign(256, value)
            distances = [abs((angle - anchor + 180) % 360 - 180) for angle in (value, other)]
            fast[key] = None if min(distances) >= 52 else (value if distances[0] < distances[1] else other)
        return {**(self.full or _blank_record(fast["t"])), **fast, "sensor_age_ms": age if self.full else None}


def parse_telemetry_line(line: str, now_ms: int | None = None) -> dict | None:
    """Parse one ground-station CSV line into a dashboard telemetry record.

    The ground station emits newline-terminated CSV with these layouts:

    * 4 columns  : ``flight_state,battery_mv,vbus_mv,battery_percent``
    * 6 columns  : 4 + ``rssi_dbm,snr_db``  (6-byte binary packet + GS link metrics)
    * 8 columns  : 4 + ``alt_m,peak_m,accel_g,uptime_s``  (older short ASCII, no link)
    * 10 columns : 8 + ``rssi_dbm,snr_db``  (short ASCII + link metrics)
    * 26 columns : 4 + ``alt_m,peak_m,accel_g,uptime_s`` + 16 live-sensor columns
      (``baro_m,temp_c,press_hpa,gps_fix,gps_sats,gps_view,lat,lon,gps_alt_m,
      vsys_mv,imu_ok,bme_ok,pmu_ok,lora_ok,enc_count,motor_on``) + ``rssi_dbm,snr_db``
    * 29 columns : 26-column layout + ``roll_deg,pitch_deg,yaw_deg`` before the
      two link-metric columns

    High-rate ``$F,...`` lines are handled by :func:`parse_fast_line`.

    Returns ``None`` for malformed lines so callers can safely ignore noise.
    """
    if now_ms is None:
        now_ms = int(time.time() * 1000)
    text = line.strip()
    if not text or text.startswith("#") or text.startswith("uptime_s,"):
        return None
    parts = [p.strip() for p in text.split(",")]
    n = len(parts)
    if n < 4:
        return None
    try:
        flight_state = int(float(parts[0]))
        if flight_state != float(parts[0]):
            return None
        battery_mv = int(round(float(parts[1])))
        vbus_mv = int(round(float(parts[2])))
        pct = int(round(float(parts[3])))
    except (ValueError, OverflowError):
        return None
    if not 0 <= flight_state <= 5:
        return None

    rec = _blank_record(now_ms)
    rec["flight_state"] = flight_state
    rec["battery_mv"] = battery_mv
    rec["vbus_mv"] = vbus_mv
    rec["battery_percent"] = pct if 0 <= pct <= 100 else None

    def as_float(s: str) -> float | None:
        try:
            v = float(s)
        except (ValueError, OverflowError):
            return None
        return v if math.isfinite(v) else None

    def as_int(s: str) -> int | None:
        v = as_float(s)
        return None if v is None else int(round(v))

    def as_flag(s: str) -> bool | None:
        v = as_int(s)
        return None if v is None else bool(v)

    def parse_core(start: int) -> None:
        alt = as_float(parts[start])
        peak = as_float(parts[start + 1])
        accel = as_float(parts[start + 2])
        uptime = as_float(parts[start + 3])
        if alt is not None:
            rec["alt_m"] = round(alt, 2)
        if peak is not None:
            rec["peak_m"] = round(peak, 2)
        if accel is not None:
            rec["accel_g"] = round(accel, 3)
        if uptime is not None:
            rec["uptime_s"] = round(uptime, 3 if len(parts) >= 31 else 2)

    def parse_link(start: int) -> None:
        rssi = as_float(parts[start])
        snr = as_float(parts[start + 1])
        if rssi is not None:
            rec["rssi_dbm"] = round(rssi, 1)
        if snr is not None:
            rec["snr_db"] = round(snr, 2)

    if n == 4:
        return rec
    if n == 6:
        parse_link(4)
        return rec
    if n == 8:
        parse_core(4)
        return rec
    if n == 10:
        parse_core(4)
        parse_link(8)
        return rec
    if n >= 26:
        parse_core(4)
        i = 8
        rec["baro_m"] = as_float(parts[i]) if as_float(parts[i]) is None else round(as_float(parts[i]), 2)
        rec["temp_c"] = as_float(parts[i + 1]) if as_float(parts[i + 1]) is None else round(as_float(parts[i + 1]), 2)
        rec["press_hpa"] = as_float(parts[i + 2]) if as_float(parts[i + 2]) is None else round(as_float(parts[i + 2]), 2)
        rec["gps_fix"] = as_int(parts[i + 3])
        rec["gps_sats"] = as_int(parts[i + 4])
        rec["gps_view"] = as_int(parts[i + 5])
        lat = as_float(parts[i + 6])
        lon = as_float(parts[i + 7])
        galt = as_float(parts[i + 8])
        rec["lat"] = None if lat is None else round(lat, 7)
        rec["lon"] = None if lon is None else round(lon, 7)
        rec["gps_alt_m"] = None if galt is None else round(galt, 2)
        rec["vsys_mv"] = as_int(parts[i + 9])
        rec["imu_ok"] = as_flag(parts[i + 10])
        rec["bme_ok"] = as_flag(parts[i + 11])
        rec["pmu_ok"] = as_flag(parts[i + 12])
        rec["lora_ok"] = as_flag(parts[i + 13])
        rec["enc_count"] = as_int(parts[i + 14])
        rec["motor_on"] = as_flag(parts[i + 15])
        if n >= 29:
            # 29 columns: 16 live-sensor columns + roll,pitch,yaw + rssi,snr
            for key, idx in (("roll_deg", 24), ("pitch_deg", 25), ("yaw_deg", 26)):
                v = as_float(parts[idx])
                rec[key] = None if v is None else round(v, 1)
            parse_link(27)
        else:
            parse_link(24)
        return rec
    return None


def telemetry_to_csv(rec: dict) -> str:
    """Format a telemetry record as one ground-station-compatible CSV line."""
    pct = rec.get("battery_percent")
    cols = [
        str(int(rec["flight_state"])),
        str(int(rec["battery_mv"])),
        str(int(rec["vbus_mv"])),
        str(int(pct)) if pct is not None else "-1",
    ]
    if rec.get("uptime_s") is not None and rec.get("alt_m") is not None:
        cols += [
            f"{float(rec['alt_m']):.2f}",
            f"{float(rec['peak_m']):.2f}",
            f"{float(rec['accel_g']):.3f}",
            f"{float(rec['uptime_s']):.2f}",
        ]
        if rec.get("baro_m") is not None and rec.get("gps_fix") is not None:
            flag = lambda v: "" if v is None else ("1" if v else "0")
            num = lambda v, f: "" if v is None else format(float(v), f)
            cols += [
                num(rec.get("baro_m"), ".2f"), num(rec.get("temp_c"), ".2f"), num(rec.get("press_hpa"), ".2f"),
                str(int(rec.get("gps_fix") or 0)), str(int(rec.get("gps_sats") or 0)), str(int(rec.get("gps_view") or 0)),
                num(rec.get("lat"), ".7f"), num(rec.get("lon"), ".7f"), num(rec.get("gps_alt_m"), ".1f"),
                str(int(rec.get("vsys_mv") or 0)), flag(rec.get("imu_ok")), flag(rec.get("bme_ok")),
                flag(rec.get("pmu_ok")), flag(rec.get("lora_ok")),
                "" if rec.get("enc_count") is None else str(int(rec["enc_count"])), flag(rec.get("motor_on")),
            ]
            if rec.get("roll_deg") is not None:
                cols += [num(rec.get("roll_deg"), ".1f"), num(rec.get("pitch_deg"), ".1f"), num(rec.get("yaw_deg"), ".1f")]
    if rec.get("rssi_dbm") is not None:
        cols += [f"{float(rec['rssi_dbm']):.1f}", f"{float(rec.get('snr_db') or 0.0):.2f}"]
    return ",".join(cols) + "\n"


def record_to_log_line(rec: dict) -> str:
    """One row for the ``--record`` log file (header: CSV_HEADER)."""
    def num(key: str, fmt: str) -> str:
        value = rec.get(key)
        return "" if value is None else format(float(value), fmt)

    def integer(key: str) -> str:
        value = rec.get(key)
        return "" if value is None else str(int(value))

    def flag(key: str) -> str:
        value = rec.get(key)
        return "" if value is None else ("1" if value else "0")

    pct = rec.get("battery_percent")
    return ",".join(
        [
            num("uptime_s", ".2f"),
            str(int(rec["flight_state"])),
            integer("battery_mv"),
            integer("vbus_mv"),
            "" if pct is None else str(int(pct)),
            num("alt_m", ".2f"), num("peak_m", ".2f"), num("accel_g", ".3f"),
            num("baro_m", ".2f"), num("temp_c", ".2f"), num("press_hpa", ".2f"),
            integer("gps_fix"), integer("gps_sats"), integer("gps_view"),
            num("lat", ".7f"), num("lon", ".7f"), num("gps_alt_m", ".1f"),
            integer("vsys_mv"), flag("imu_ok"), flag("bme_ok"), flag("pmu_ok"), flag("lora_ok"),
            integer("enc_count"), flag("motor_on"),
            num("roll_deg", ".1f"), num("pitch_deg", ".1f"), num("yaw_deg", ".1f"),
            num("rssi_dbm", ".1f"), num("snr_db", ".2f"),
        ]
    ) + "\n"


def parse_log_line(line: str, now_ms: int | None = None) -> dict | None:
    """Parse a row of a ``--record`` CSV log back into a telemetry record.

    Supports both the current 26-column log format and the original 8-column
    format (``uptime_s,flight_state,battery_mv,vbus_mv,battery_percent,alt_m,
    peak_m,accel_g``).
    """
    text = line.strip()
    if not text or text.startswith("#") or text.startswith("uptime_s,"):
        return None
    if now_ms is None:
        now_ms = int(time.time() * 1000)
    parts = [p.strip() for p in text.split(",")]
    if len(parts) < 8:
        return None

    def fval(i: int) -> float | None:
        if i >= len(parts) or parts[i] == "":
            return None
        try:
            v = float(parts[i])
        except (ValueError, OverflowError):
            return None
        return v if math.isfinite(v) else None

    def ival(i: int) -> int | None:
        v = fval(i)
        return None if v is None else int(round(v))

    def bval(i: int) -> bool | None:
        v = ival(i)
        return None if v is None else bool(v)

    flight_state = ival(1)
    batt = ival(2)
    vbus = ival(3)
    if flight_state is None or not 0 <= flight_state <= 5 or (batt is None and parts[2]) or (vbus is None and parts[3]):
        return None
    rec = _blank_record(now_ms)
    rec["flight_state"] = flight_state
    rec["battery_mv"] = batt
    rec["vbus_mv"] = vbus
    rec["battery_percent"] = ival(4)
    uptime = fval(0)
    rec["uptime_s"] = None if uptime is None else round(uptime, 3 if len(parts) >= 31 else 2)
    for key, idx, nd in (("alt_m", 5, 2), ("peak_m", 6, 2), ("accel_g", 7, 3)):
        v = fval(idx)
        rec[key] = None if v is None else round(v, nd)
    if len(parts) >= 26:
        for key, idx, nd in (("baro_m", 8, 2), ("temp_c", 9, 2), ("press_hpa", 10, 2)):
            v = fval(idx)
            rec[key] = None if v is None else round(v, nd)
        rec["gps_fix"] = ival(11)
        rec["gps_sats"] = ival(12)
        rec["gps_view"] = ival(13)
        for key, idx, nd in (("lat", 14, 7), ("lon", 15, 7), ("gps_alt_m", 16, 1)):
            v = fval(idx)
            rec[key] = None if v is None else round(v, nd)
        rec["vsys_mv"] = ival(17)
        rec["imu_ok"] = bval(18)
        rec["bme_ok"] = bval(19)
        rec["pmu_ok"] = bval(20)
        rec["lora_ok"] = bval(21)
        rec["enc_count"] = ival(22)
        rec["motor_on"] = bval(23)
        if len(parts) >= 31:
            rec["sequence"] = ival(29)
            rec["simulated"] = bval(30)
            if len(parts) >= 37:
                rec.update(sensor_age_ms=ival(31), recorded_ms=ival(32), station_version=parts[33],
                           flight_version=parts[34], station_build=parts[35], flight_build=parts[36])
        if len(parts) >= 29:
            for key, idx in (("roll_deg", 24), ("pitch_deg", 25), ("yaw_deg", 26)):
                v = fval(idx)
                rec[key] = None if v is None else round(v, 1)
            li = 27
        else:
            li = 24
        rssi = fval(li)
        snr = fval(li + 1)
        rec["rssi_dbm"] = None if rssi is None else round(rssi, 1)
        rec["snr_db"] = None if snr is None else round(snr, 2)
    return rec


# --------------------------------------------------------------------------
# Demo flight (same physics as the in-browser demo in index.html)
# --------------------------------------------------------------------------
G0 = 9.80665


class DemoFlight:
    """Synthetic flight profile: pad -> armed -> burn -> coast -> chute -> landed."""

    PAD_S = 2.0
    ARMED_S = 1.5
    BURN_S = 1.4
    CHUTE_DECEL = 25.0
    CHUTE_SPEED = 8.0
    LANDED_HOLD_S = 3.5

    def __init__(self, apogee_m: float = 152.0) -> None:
        self.apogee_target = apogee_m
        self.reset()

    def reset(self) -> None:
        self.t = 0.0
        self.uptime_s = 3.0
        self.vbat = 4.14
        self.vbus = 0.0
        self.state = 0
        self.state_t = 0.0
        self.alt = 0.0
        self.peak = 0.0
        self.vel = 0.0
        self.accel = 0.0  # specific force minus 1 g (matches FC telemetry)
        # Burn kinematics: constant net acceleration for BURN_S gives an
        # apogee of `apogee_m` (burn altitude + ballistic coast v^2 / 2g).
        burn = self.BURN_S
        self.vbo = (-G0 * burn + math.sqrt(G0 * G0 * burn * burn + 8.0 * G0 * self.apogee_target)) / 2.0
        self.net_a = self.vbo / burn
        self.parachute = False

    def step(self, dt: float) -> dict:
        self.t += dt
        self.uptime_s += dt
        self.state_t += dt

        if self.state == 0:  # IDLE on the pad
            self.accel = 0.0
            if self.state_t >= self.PAD_S:
                self._enter(1)
        elif self.state == 1:  # ARMED, waiting on the pad
            self.accel = 0.0
            if self.state_t >= self.ARMED_S:
                self._enter(2)
        elif self.state == 2:  # BURN
            self.accel = self.net_a / G0
            self.vel += self.net_a * dt
            self.alt += self.vel * dt
            self.peak = max(self.peak, self.alt)
            if self.state_t >= self.BURN_S:
                self._enter(3)
        elif self.state == 3:  # COAST (ballistic)
            self.accel = -1.0
            self.vel -= G0 * dt
            self.alt += self.vel * dt
            self.peak = max(self.peak, self.alt)
            if self.vel <= 0.0:
                self.vel = 0.0
                self.accel = 0.0
            if self.alt < self.peak - 1.0 or self.vel <= 0.0:
                self.parachute = False
                self._enter(4)
        elif self.state == 4:  # DESCENT under parachute
            if not self.parachute:
                self.vel -= self.CHUTE_DECEL * dt
                self.accel = -self.CHUTE_DECEL / G0
                if self.vel <= -self.CHUTE_SPEED:
                    self.vel = -self.CHUTE_SPEED
                    self.parachute = True
                    self.accel = 0.0
            else:
                self.accel = 0.0
            self.alt += self.vel * dt
            if self.alt <= 0.0:
                self.alt = 0.0
                self.vel = 0.0
                self.accel = 0.0
                self._enter(5)
        else:  # LANDED
            self.accel = 0.0
            if self.state_t >= self.LANDED_HOLD_S:
                self.reset()

        # Slow battery sag while drawing current (purely cosmetic).
        self.vbat = max(3.30, self.vbat - 0.0012 * dt)
        pct = int(round(max(0.0, min(1.0, (self.vbat - 3.30) / (4.20 - 3.30))) * 100.0))

        # Live-sensor fields (small deterministic wobble so the panels look alive).
        t = self.t
        baro = self.alt + 0.12 * math.sin(t * 2.1)
        press = 1013.25 * max(0.0, 1.0 - baro / 44330.0) ** 5.25588 + 0.03 * math.sin(t * 1.3)
        temp = 21.6 - 0.0065 * self.alt + 0.05 * math.sin(t * 0.7)
        sway = {0: 0.35, 1: 0.5, 2: 0.55, 3: 1.3, 4: 1.6}.get(self.state, 0.15)
        roll_deg = sway * (3.4 * math.sin(t * 0.9) + 1.1 * math.sin(t * 2.3 + 0.5))
        pitch_deg = sway * (2.6 * math.sin(t * 0.7 + 1.1) + 0.8 * math.sin(t * 1.9))
        yaw_deg = (t * (28 if self.state == 4 else 9)) % 360
        return {
            "type": "telemetry",
            "t": int(time.time() * 1000),
            "flight_state": self.state,
            "battery_mv": int(round(self.vbat * 1000)),
            "vbus_mv": int(round(self.vbus * 1000)),
            "battery_percent": pct,
            "alt_m": round(self.alt, 2),
            "peak_m": round(self.peak, 2),
            "accel_g": round(self.accel, 3),
            "uptime_s": round(self.uptime_s, 2),
            "baro_m": round(baro, 2),
            "temp_c": round(temp, 2),
            "press_hpa": round(press, 2),
            "gps_fix": 1,
            "gps_sats": 11,
            "gps_view": 15,
            "lat": round(37.4852000 + 0.00001 * math.sin(t * 0.2), 7),
            "lon": round(-122.2270000 + 0.00001 * math.cos(t * 0.2), 7),
            "gps_alt_m": round(self.alt + 5.2 + 0.3 * math.sin(t * 1.3), 2),
            "vsys_mv": 5020,
            "imu_ok": True,
            "bme_ok": True,
            "pmu_ok": True,
            "lora_ok": True,
            "enc_count": 0,
            "motor_on": False,
            "rssi_dbm": round(-61.5 + 3.5 * math.sin(t * 0.8), 1),
            "snr_db": round(8.7 + 1.2 * math.sin(t * 1.1), 2),
            "roll_deg": round(roll_deg, 1),
            "pitch_deg": round(pitch_deg, 1),
            "yaw_deg": round(yaw_deg, 1),
        }

    def _enter(self, state: int) -> None:
        self.state = state
        self.state_t = 0.0


# --------------------------------------------------------------------------
# Hub: fan-out of events to all connected browsers (SSE)
# --------------------------------------------------------------------------
class Archive(mission.Journal):
    def __init__(self, folder):
        super().__init__(folder, CSV_HEADER, record_to_log_line)


class Hub:
    def __init__(self, record_path: str | None = None) -> None:
        self._lock = threading.Lock()
        self._clients: list[queue.Queue] = []
        self._last_status: dict = {
            "type": "status",
            "source": "",
            "state": "starting",
            "detail": "Bridge starting",
            "t": int(time.time() * 1000),
        }
        self._last_telemetry: dict | None = None
        self.fc_port: str | None = None
        self.pad_link: PadLink | None = None
        self.calibration_lock = threading.Lock()
        self.last_received = None
        self.archive = None
        self._record_lock = threading.Lock()
        self.writer = None
        self.closed = False
        build = Path(__file__).with_name("BUILD_ID")
        self.build = build.read_text().strip()[:12] if build.is_file() else "local"
        self._record_file = None
        if record_path:
            path = Path(record_path)
            new_file = not path.exists() or path.stat().st_size == 0
            self._record_file = open(path, "a", encoding="utf-8", newline="")
            if new_file:
                self._record_file.write(CSV_HEADER)
                self._record_file.flush()

    def close(self) -> None:
        with self._record_lock:
            self.closed = True
            if self.writer:
                if self.archive:
                    self.writer.queue.put((self.archive.close, ()))
                self.writer.close()
            if self._record_file:
                self._record_file.close()
                self._record_file = None

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=512)
        with self._lock:
            self._clients.append(q)
            q.put_nowait(self._last_status)
            if self._last_telemetry is not None:
                q.put_nowait({**self._last_telemetry, "cached": True})
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self._lock:
            if q in self._clients:
                self._clients.remove(q)

    def client_count(self) -> int:
        with self._lock:
            return len(self._clients)

    def publish_status(self, source: str, state: str, detail: str) -> None:
        with self._lock:
            prev = self._last_status
            if prev["source"] == source and prev["state"] == state and prev["detail"] == detail:
                return  # unchanged -> don't spam browsers
            msg = {
                "type": "status",
                "source": source,
                "state": state,
                "detail": detail,
                "t": int(time.time() * 1000),
            }
            if self.pad_link:
                self.pad_link.reset()
            self._last_status = msg
            self.last_received = None
            clients = list(self._clients)
        self.event("transport " + state)
        self._broadcast(msg, clients)

    def _submit(self, fn, *args):
        with self._record_lock:
            if self.closed:
                return
            if not self.writer:
                self.writer = mission.Writer()
            self.writer.submit(fn, *args)

    def event(self, text):
        if self.archive:
            self._submit(self.archive.event, text)

    def publish(self, rec: dict, lines=()) -> None:
        if rec.get("type") != "telemetry":
            return
        if self.archive:
            rec = dict(rec, dashboard_build=self.build, received_ms=rec.get("t"))
            self._submit(self.archive.append, rec, lines)
        with self._lock:
            self._last_telemetry = rec
            self.last_received = time.monotonic()
            clients = list(self._clients)
            rec_file = self._record_file
        if rec_file is not None:
            self._submit(rec_file.write, record_to_log_line(rec))
        self._broadcast(rec, clients)

    def _broadcast(self, msg: dict, clients: list[queue.Queue]) -> None:
        for q in clients:
            try:
                q.put_nowait(msg)
            except queue.Full:
                # Slow browser: drop its oldest event and try once more.
                try:
                    q.get_nowait()
                    q.put_nowait({**msg, "overrun": True})
                except (queue.Empty, queue.Full):
                    pass


# --------------------------------------------------------------------------
# Windows raw serial port (stdlib ctypes only) for --serial COMx mode
# --------------------------------------------------------------------------
if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    class _Dcb(ctypes.Structure):
        _fields_ = [
            ("DCBlength", wintypes.DWORD), ("BaudRate", wintypes.DWORD),
            ("flags", wintypes.DWORD), ("wReserved", wintypes.WORD),
            ("XonLim", wintypes.WORD), ("XoffLim", wintypes.WORD),
            ("ByteSize", wintypes.BYTE), ("Parity", wintypes.BYTE),
            ("StopBits", wintypes.BYTE), ("XonChar", ctypes.c_char),
            ("XoffChar", ctypes.c_char), ("ErrorChar", ctypes.c_char),
            ("EofChar", ctypes.c_char), ("EvtChar", ctypes.c_char),
            ("wReserved1", wintypes.WORD),
        ]

    class _CommTimeouts(ctypes.Structure):
        _fields_ = [
            ("ReadIntervalTimeout", wintypes.DWORD),
            ("ReadTotalTimeoutMultiplier", wintypes.DWORD),
            ("ReadTotalTimeoutConstant", wintypes.DWORD),
            ("WriteTotalTimeoutMultiplier", wintypes.DWORD),
            ("WriteTotalTimeoutConstant", wintypes.DWORD),
        ]


class WinSerialPort:
    """Minimal raw Win32 COM-port reader (no pyserial needed).

    DTR/RTS flow control is left disabled so opening the port never toggles the
    ESP32-S3 USB-Serial-JTAG reset/boot lines.
    """

    def __init__(self, port: str, baud: int = 115200) -> None:
        if sys.platform != "win32":
            raise OSError("--serial is only supported on Windows")
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self._k32 = k32
        k32.CreateFileW.restype = wintypes.HANDLE
        k32.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                                    wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
        k32.GetCommState.argtypes = [wintypes.HANDLE, ctypes.POINTER(_Dcb)]
        k32.SetCommState.argtypes = [wintypes.HANDLE, ctypes.POINTER(_Dcb)]
        k32.SetCommTimeouts.argtypes = [wintypes.HANDLE, ctypes.POINTER(_CommTimeouts)]
        k32.ReadFile.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                                 ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
        k32.WriteFile.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                                  ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
        k32.PurgeComm.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k32.CloseHandle.argtypes = [wintypes.HANDLE]

        handle = k32.CreateFileW("\\\\.\\" + port, 0x80000000 | 0x40000000, 0, None, 3, 0, None)
        if not handle or handle == ctypes.c_void_p(-1).value:
            raise OSError(ctypes.get_last_error(), f"cannot open {port}")
        self._h = handle
        try:
            dcb = _Dcb()
            dcb.DCBlength = ctypes.sizeof(_Dcb)
            if not k32.GetCommState(handle, ctypes.byref(dcb)):
                raise OSError(ctypes.get_last_error(), f"GetCommState failed on {port}")
            dcb.BaudRate = baud
            dcb.ByteSize = 8
            dcb.Parity = 0  # NOPARITY
            dcb.StopBits = 0  # ONESTOP
            dcb.flags = 0x0001  # fBinary only: DTR/RTS control disabled, no reset pulse
            if not k32.SetCommState(handle, ctypes.byref(dcb)):
                raise OSError(ctypes.get_last_error(), f"SetCommState failed on {port}")
            # Short reads: return after ~100 ms even with no data so the thread stays responsive.
            timeouts = _CommTimeouts(50, 0, 100, 0, 0)
            k32.SetCommTimeouts(handle, ctypes.byref(timeouts))
            k32.PurgeComm(handle, 0x0001 | 0x0002 | 0x0004 | 0x0008)
        except Exception:
            self.close()
            raise
        self._buf = ctypes.create_string_buffer(1024)

    def discard_input(self) -> None:
        self._k32.PurgeComm(self._h, 0x0002 | 0x0008)  # RXABORT | RXCLEAR

    def read(self, max_bytes: int = 512) -> bytes:
        n = wintypes.DWORD(0)
        if not self._k32.ReadFile(self._h, self._buf, min(max_bytes, len(self._buf)), ctypes.byref(n), None):
            raise OSError(ctypes.get_last_error(), "ReadFile failed")
        return self._buf.raw[: n.value]

    def write(self, data: bytes) -> None:
        written = wintypes.DWORD(0)
        if not self._k32.WriteFile(self._h, data, len(data), ctypes.byref(written), None):
            raise OSError(ctypes.get_last_error(), "WriteFile failed")
        if written.value != len(data):
            raise OSError(0, f"short write ({written.value}/{len(data)} bytes)")

    def close(self) -> None:
        h = getattr(self, "_h", None)
        if h:
            try:
                self._k32.CloseHandle(h)
            except Exception:
                pass
            self._h = None


# Commands the dashboard can send to the flight computer over its USB serial
# port (--fc-port, e.g. COM8). "zero" runs the FC's guided calibration: gyro
# bias, resting up-vector, attitude trim (current pose = 0,0,0) and the
# barometric pad zero (altitude = distance from pad, 0 at the pad).
FC_ACTIONS = {
    "zero": ["calibrate"],
    "calibrate": ["calibrate"],
}


def calibration_guard(hub: Hub) -> str:
    if not hub.fc_port and not hub.pad_link:
        return "Pair the flight computer for LoRa or configure --fc-port for USB."
    if hub.pad_link and not hub.pad_link.available():
        return "Waiting for a paired LoRa beacon from an idle flight computer."
    with hub._lock:
        status = hub._last_status
        r = hub._last_telemetry or {}
        if status["source"] != "gs" or status["state"] != "connected":
            return "Live ground station required."
        if hub.last_received is None or time.monotonic() - hub.last_received >= 3:
            return "Waiting for fresh telemetry."
        if (r.get("sensor_age_ms") or 0)>1000:
            return "Waiting for a fresh sensor snapshot."
        if r.get("simulated"):
            return "Simulation cannot calibrate hardware."
        if r.get("flight_state") != 0:
            return "Flight computer must be IDLE."
        if r.get("imu_ok") is not True or r.get("bme_ok") is not True:
            return "Waiting for healthy IMU and barometer."
    return ""


def calibrate_pad(hub: Hub, action: str) -> tuple[bool, str]:
    if not hub.calibration_lock.acquire(blocking=False):
        return False, "Calibration already running."
    try:
        reason = calibration_guard(hub)
        if reason:
            return False, reason
        if action not in FC_ACTIONS:
            return False, "Unknown action."
        if hub.pad_link:
            result = hub.pad_link.calibrate()
        else:
            result = run_fc_action(hub.fc_port, action)
        hub.event("calibration " + ("confirmed" if result[0] else "unconfirmed"))
        return result
    finally:
        hub.calibration_lock.release()


def calibration_reply(ser: WinSerialPort, timeout: float = 8.0) -> tuple[bool, str]:
    deadline = time.monotonic() + timeout
    buffer = b""
    started = False
    imu = baro = ""
    while time.monotonic() < deadline:
        buffer += ser.read(512)
        while b"\n" in buffer:
            raw, buffer = buffer.split(b"\n", 1)
            line = raw.decode("ascii", "replace").strip()
            if line.startswith("[CAL] start:"):
                started, imu, baro = True, "", ""
            elif started and line.startswith("[CAL] IMU:"):
                imu = line[11:].strip()
            elif started and line.startswith("[CAL] BARO:"):
                baro = line[12:].strip()
            elif started and line.startswith("[CAL] done:"):
                ok = bool(re.search(r"\|g\|=[0-9.]+ g", imu) and "gyro bias" in imu
                          and re.search(r"pad pressure [0-9.]+ hPa", baro))
                return ok, f"IMU {imu or 'unconfirmed'} / Barometer {baro or 'unconfirmed'}"
        buffer = buffer[-4096:]
    return False, "No complete firmware response. Calibration unconfirmed."


def check_usb_pose(ser: WinSerialPort, timeout: float = 3.0) -> str:
    """Check the directly connected device before writing anything."""
    deadline = time.monotonic() + timeout
    buf = b""
    while time.monotonic() < deadline:
        buf += ser.read(512)
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            fields = line.strip().split(b",")
            if fields[0] != b"$FC" or len(fields) < 24:
                continue
            if fields[1:3] != [b"IDLE", b"LIVE"]:
                return "USB flight computer is not in live IDLE."
            if fields[11:13] != [b"1", b"1"] or fields[23] != b"0":
                return "Check USB IMU, barometer and motor status."
            return ""
        buf = buf[-4096:]
    return "No fresh $FC USB telemetry. Check port and firmware."


def run_fc_action(port: str | None, action: str) -> tuple[bool, str]:
    cmds = FC_ACTIONS.get(action)
    if not cmds:
        return False, f"unknown action: {action!r}"
    if not port:
        return False, "no --fc-port configured (start dashboard.py with --fc-port COM8)"
    try:
        ser = WinSerialPort(port, 115200)
    except OSError as exc:
        return False, f"cannot open flight computer on {port}: {exc}"
    try:
        ser.discard_input()
        reason = check_usb_pose(ser)
        if reason:
            return False, reason
        ser.write(("\n".join(cmds) + "\n").encode("ascii"))
        return calibration_reply(ser)
    except OSError as exc:
        return False, f"serial communication with {port} failed: {exc}"
    finally:
        ser.close()



def run_serial_source(hub: Hub, port: str, stop: threading.Event, baud: int = 115200) -> None:
    """Read CSV telemetry lines from the ground station's USB port (e.g. COM9)."""
    while not stop.is_set():
        hub.publish_status("gs", "connecting", f"Connecting to ground station on USB {port}")
        try:
            ser = WinSerialPort(port, baud)
        except OSError as exc:
            hub.publish_status("gs", "disconnected", f"Ground station not reachable on USB {port} ({exc})")
            stop.wait(2.0)
            continue
        try:
            hub.publish_status("gs", "connected", f"Connected to ground station via USB {port} - LoRa downlink live")
            time.sleep(0.1)
            ser.discard_input()  # skip any stale lines buffered while nobody was reading
            buf = b""
            feed = GroundFeed()
            while not stop.is_set():
                if hub.pad_link:
                    hub.pad_link.pump(ser.write)
                chunk = ser.read(512)
                if not chunk:
                    continue
                buf += chunk
                while b"\n" in buf:
                    raw, buf = buf.split(b"\n", 1)
                    text = raw.decode("ascii", "replace").strip()
                    if hub.pad_link and hub.pad_link.accept(text):
                        continue
                    feed.receive(hub, text)
                if len(buf) > 4096:
                    buf = b""
        except OSError as exc:
            hub.publish_status("gs", "disconnected", f"USB serial {port} read failed ({exc})")
        finally:
            ser.close()
        stop.wait(2.0)


# --------------------------------------------------------------------------
# Telemetry sources
# --------------------------------------------------------------------------
def run_gs_source(hub: Hub, host: str, port: int, stop: threading.Event) -> None:
    """Read CSV lines from the ground station TCP server, reconnecting forever."""
    while not stop.is_set():
        hub.publish_status("gs", "connecting", f"Connecting to ground station {host}:{port}")
        try:
            with socket.create_connection((host, port), timeout=4.0) as sock:
                sock.settimeout(0.5)
                hub.publish_status("gs", "connected", f"Connected to ground station {host}:{port}")
                buf = b""
                feed = GroundFeed()
                while not stop.is_set():
                    try:
                        if hub.pad_link:
                            hub.pad_link.pump(sock.sendall)
                        chunk = sock.recv(1024)
                    except socket.timeout:
                        continue
                    if not chunk:
                        break
                    buf += chunk
                    while b"\n" in buf:
                        raw, buf = buf.split(b"\n", 1)
                        text = raw.decode("ascii", "replace").strip()
                        if hub.pad_link and hub.pad_link.accept(text):
                            continue
                        feed.receive(hub, text)
                hub.publish_status("gs", "disconnected", "Ground station closed the connection")
        except OSError as exc:
            hub.publish_status("gs", "disconnected", f"Ground station not reachable at {host}:{port} ({exc})")
        stop.wait(2.0)


def run_demo_source(hub: Hub, stop: threading.Event, interval: float = 0.1) -> None:
    hub.publish_status("demo", "connected", "Synthetic demo flight (no hardware)")
    flight = DemoFlight()
    next_t = time.monotonic()
    while not stop.is_set():
        next_t += interval
        hub.publish(flight.step(interval))
        delay = next_t - time.monotonic()
        if delay > 0:
            stop.wait(delay)
        else:
            next_t = time.monotonic()


def run_replay_source(hub: Hub, path: str, stop: threading.Event, max_gap: float = 3.0) -> None:
    hub.publish_status("replay", "connecting", f"Loading {path}")
    try:
        if str(path).endswith(".sqlite3"):
            lines = mission.replay(path)
        else:
            lines = Path(path).open(encoding="utf-8")
    except OSError as exc:
        hub.publish_status("replay", "disconnected", f"Cannot read {path}: {exc}")
        return
    hub.publish_status("replay", "connected", f"Replaying {Path(path).name}")
    prev_uptime: float | None = None
    first = True
    try:
        for line in lines:
            if stop.is_set():
                return
            rec = line if isinstance(line,dict) else parse_log_line(line)
            if rec is None:
                continue
            uptime = rec.get("uptime_s")
            if isinstance(line,dict):
                uptime = line["t"]/1000
            elif rec.get("recorded_ms") is not None:
                uptime = rec["recorded_ms"]/1000
            if not first:
                if uptime is not None and prev_uptime is not None:
                    dt = uptime - prev_uptime
                    stop.wait(max(0.0, dt) if isinstance(line,dict) else dt if 0.0 < dt <= max_gap else 0.5)
                else:
                    stop.wait(0.5)
            if stop.is_set():
                return
            hub.publish(rec)
            first = False
            prev_uptime = uptime if uptime is not None else prev_uptime
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as exc:
        hub.publish_status("replay","disconnected",f"Replay failed: {exc}")
        return
    finally:
        lines.close()
    hub.publish_status("replay", "finished", f"Replay of {Path(path).name} finished")


# --------------------------------------------------------------------------
# HTTP server
# --------------------------------------------------------------------------
def make_handler(hub: Hub, stop: threading.Event):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "LaunchDashboard/1.1"

        def handle(self) -> None:
            try:
                super().handle()
            except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
                # A browser tab can close while this handler waits for another request.
                self.close_connection = True

        def log_message(self, fmt: str, *args) -> None:  # keep console quiet
            return

        def do_GET(self) -> None:  # noqa: N802 (http.server naming)
            path = self.path.split("?", 1)[0]
            if path == "/history" or path.startswith("/history/"):
                if (self.client_address[0] not in ("127.0.0.1", "::1")
                        or not re.fullmatch(r"(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?", self.headers.get("Host", ""))
                        or self.headers.get("X-Darc-Local") != "1" or not hub.archive):
                    self._send(403, b"Local archives unavailable")
                    return
                try:
                    if hub.writer:
                        hub.writer.drain()
                    root = hub.archive.folder
                    active = hub.archive.file
                    names = sorted((f.name for f in root.glob("*.csv")
                                    if re.fullmatch(r"[0-9]{8}-[0-9]{6}Z-[0-9]+\.csv", f.name)
                                    and not f.is_symlink() and f.is_file()
                                    and (not active or Path(active.name) != f)), reverse=True)
                    if path == "/history":
                        self._send(200, json.dumps(names).encode(), "application/json")
                    elif path[9:] in names:
                        self._send(200, (root / path[9:]).read_bytes(), "text/csv")
                    else:
                        self._send(404, b"Archive unavailable")
                except OSError:
                    self._send(503, b"Archive unavailable")
                return
            if path in ("/", "/index.html"):
                self._serve_file(DIST_INDEX, "text/html; charset=utf-8")
            elif path.startswith("/assets/"):
                name = path[len("/assets/"):]
                if not name or "/" in name or "\\" in name or ".." in name:
                    self._send(404, b"not found\n", "text/plain; charset=utf-8")
                    return
                ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                self._serve_file(DIST_ASSETS / name, ASSET_MIME.get(ext, "application/octet-stream"))
            elif path in {"/models/rocket.json", "/models/rocket.bin",
                          *(f"/models/flap-{i}.bin" for i in range(4))}:
                mime = "application/json" if path.endswith(".json") else "application/octet-stream"
                self._serve_file(DIST_DIR / path[1:], mime)
            elif path == "/events":
                self._sse()
            elif path == "/healthz":
                payload = {
                    "ok": True,
                    "clients": hub.client_count(),
                    "dashboard_build": hub.build,
                    "recording_drops": hub.writer.dropped if hub.writer else 0,
                    "archive": ((hub.writer.error if hub.writer else None) or hub.archive.error or ("active" if hub.archive.file else "ready")) if hub.archive else "off",
                    "recording": hub._record_file is not None,
                    "calibration_block": calibration_guard(hub),
                    "calibration_route": "LoRa" if hub.pad_link else "USB" if hub.fc_port else None,
                    "status": hub._last_status,  # noqa: SLF001 (internal read)
                }
                self._send(200, json.dumps(payload).encode("utf-8"), "application/json")
            else:
                self._send(404, b"not found\n", "text/plain; charset=utf-8")

        def do_POST(self) -> None:  # noqa: N802 (http.server naming)
            path = self.path.split("?", 1)[0]
            if path != "/command":
                self._send(404, b"not found\n", "text/plain; charset=utf-8")
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except (ValueError, OverflowError):
                length = 0
            body = self.rfile.read(length) if length > 0 else b"{}"
            try:
                req = json.loads(body.decode("utf-8") or "{}")
            except (ValueError, UnicodeDecodeError):
                req = {}
            action = str(req.get("action", "")) if isinstance(req, dict) else ""
            if self.client_address[0] not in ("127.0.0.1", "::1"):
                self._send(403, b"commands require local dashboard", "text/plain")
                return
            if self.headers.get_content_type() != "application/json":
                self._send(415, b"expected JSON", "text/plain")
                return
            ok, detail = calibrate_pad(hub, action)
            self._send(200, json.dumps({"ok": ok, "detail": detail}).encode("utf-8"), "application/json")

        def _serve_file(self, file: Path, ctype: str) -> None:
            try:
                body = file.read_bytes()
            except OSError:
                self._send(500, f"{file.name} missing (run `npm run build` in web/)\n".encode(), "text/plain; charset=utf-8")
                return
            self._send(200, body, ctype)

        def _send(self, code: int, body: bytes, ctype: str = "text/plain; charset=utf-8") -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _sse(self) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-store")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            q = hub.subscribe()
            try:
                while not stop.is_set():
                    try:
                        msg = q.get(timeout=1.0)
                    except queue.Empty:
                        self.wfile.write(b": keep-alive\n\n")
                        self.wfile.flush()
                        continue
                    data = "data: " + json.dumps(msg, separators=(",", ":")) + "\n\n"
                    self.wfile.write(data.encode("utf-8"))
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            finally:
                hub.unsubscribe(q)

    return Handler


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------
def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Launch Dashboard bridge for the dtech-rocketry ground station")
    p.add_argument("--gs-host", default="192.168.71.1", help="ground station IP (default 192.168.71.1)")
    p.add_argument("--gs-port", type=int, default=5005, help="ground station TCP port (default 5005)")
    p.add_argument("--serial", metavar="PORT",
                   help="read telemetry from the ground station's USB serial port (e.g. COM9) instead of Wi-Fi TCP")
    p.add_argument("--pad-key", type=Path, help="LoRa calibration pairing key (default ~/.darc-pad.key)")
    p.add_argument("--fc-port", metavar="PORT",
                   help="flight computer USB serial port (e.g. COM8) for dashboard commands such as the Zero button")
    p.add_argument("--bind", default="127.0.0.1", help="HTTP bind address (default 127.0.0.1)")
    p.add_argument("--http-port", type=int, default=8080, help="HTTP port for the dashboard (default 8080)")
    p.add_argument("--demo", action="store_true", help="serve a synthetic demo flight instead of the ground station")
    p.add_argument("--replay", metavar="CSV", help="replay a CSV recorded with --record instead of the ground station")
    p.add_argument("--archive-dir", type=Path, default=Path.home() / ".darc" / "flights")
    p.add_argument("--no-archive", action="store_true")
    p.add_argument("--record", metavar="CSV", help="append all telemetry to this CSV log file")
    p.add_argument("--no-browser", action="store_true", help="do not open the dashboard in the default browser")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    stop = threading.Event()
    hub = Hub(record_path=args.record)
    if not (args.no_archive or args.demo or args.replay):
        hub.archive = Archive(args.archive_dir)
    hub.fc_port = args.fc_port
    if args.fc_port and args.pad_key:
        raise SystemExit("Choose direct USB (--fc-port) or LoRa (--pad-key).")
    key_path = args.pad_key or Path.home() / ".darc-pad.key"
    if not args.fc_port and not args.demo and not args.replay and (args.pad_key or key_path.is_file()):
        hub.pad_link = PadLink(read_key(key_path))
        print("Pad calibration via paired LoRa")

    if args.demo:
        source_thread = threading.Thread(target=run_demo_source, args=(hub, stop), name="demo-source", daemon=True)
    elif args.replay:
        source_thread = threading.Thread(
            target=run_replay_source, args=(hub, args.replay, stop), name="replay-source", daemon=True
        )
    elif args.serial:
        source_thread = threading.Thread(
            target=run_serial_source, args=(hub, args.serial, stop), name="serial-source", daemon=True
        )
    else:
        source_thread = threading.Thread(
            target=run_gs_source, args=(hub, args.gs_host, args.gs_port, stop), name="gs-source", daemon=True
        )
    source_thread.start()

    handler = make_handler(hub, stop)
    httpd = ThreadingHTTPServer((args.bind, args.http_port), handler)
    httpd.daemon_threads = True

    shown_host = "localhost" if args.bind in ("127.0.0.1", "0.0.0.0") else args.bind
    url = f"http://{shown_host}:{args.http_port}/"
    if args.demo:
        mode = "DEMO (synthetic flight)"
    elif args.replay:
        mode = f"REPLAY {args.replay}"
    elif args.serial:
        mode = f"LIVE ground station on USB {args.serial} (LoRa downlink)"
    else:
        mode = f"LIVE ground station {args.gs_host}:{args.gs_port}"
    print(f"Launch Dashboard bridge: {mode}")
    print(f"Dashboard: {url}   (Ctrl+C to stop)")
    if args.record:
        print(f"Recording telemetry to {args.record}")

    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()

    try:
        httpd.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        stop.set()
        httpd.server_close()
        hub.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())

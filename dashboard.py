#!/usr/bin/env python3
"""Launch Dashboard bridge.

Connects to the ground station's TCP telemetry stream (Wi-Fi AP ``RocketGS``,
``192.168.71.1:5005``), parses each CSV line, and relays it to browsers as
Server-Sent Events while serving ``index.html``.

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
import socket
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
INDEX_HTML = ROOT / "index.html"

STATE_NAMES = ["IDLE", "ARMED", "BURN", "COAST", "DESCENT", "LANDED"]

# Recorded / replayed CSV file header (files written by --record include it).
CSV_HEADER = (
    "uptime_s,flight_state,battery_mv,vbus_mv,battery_percent,"
    "alt_m,peak_m,accel_g\n"
)


# --------------------------------------------------------------------------
# Telemetry parsing / formatting
# --------------------------------------------------------------------------
def parse_telemetry_line(line: str, now_ms: int | None = None) -> dict | None:
    """Parse one ground-station CSV line into a dashboard telemetry record.

    Base format (documented in the ground-station README)::

        flight_state,battery_mv,vbus_mv,battery_percent

    Optional trailing columns (present for the Arduino flight computer's
    ASCII ``FC,...`` telemetry, absent for the binary packet)::

        ...,alt_m,peak_m,accel_g,uptime_s

    Returns ``None`` for malformed lines so callers can safely ignore noise.
    """
    if now_ms is None:
        now_ms = int(time.time() * 1000)
    text = line.strip()
    if not text or text.startswith("#") or text.startswith("uptime_s,"):
        return None
    parts = [p.strip() for p in text.split(",")]
    if len(parts) < 4:
        return None
    try:
        flight_state = int(round(float(parts[0])))
        battery_mv = int(round(float(parts[1])))
        vbus_mv = int(round(float(parts[2])))
        pct = int(round(float(parts[3])))
    except ValueError:
        return None
    if not 0 <= flight_state <= 5:
        return None

    rec: dict = {
        "type": "telemetry",
        "t": now_ms,
        "flight_state": flight_state,
        "battery_mv": battery_mv,
        "vbus_mv": vbus_mv,
        "battery_percent": pct if 0 <= pct <= 100 else None,
        "alt_m": None,
        "peak_m": None,
        "accel_g": None,
        "uptime_s": None,
    }
    if len(parts) >= 8:
        try:
            alt_m = float(parts[4])
            peak_m = float(parts[5])
            accel_g = float(parts[6])
            uptime_s = float(parts[7])
        except ValueError:
            return rec
        if all(math.isfinite(v) for v in (alt_m, peak_m, accel_g, uptime_s)):
            rec["alt_m"] = round(alt_m, 2)
            rec["peak_m"] = round(peak_m, 2)
            rec["accel_g"] = round(accel_g, 3)
            rec["uptime_s"] = round(uptime_s, 2)
    return rec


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
    return ",".join(cols) + "\n"


def record_to_log_line(rec: dict) -> str:
    """One row for the ``--record`` log file (header: CSV_HEADER)."""
    def f(key: str, fmt: str) -> str:
        value = rec.get(key)
        return "" if value is None else format(float(value), fmt)

    pct = rec.get("battery_percent")
    return ",".join(
        [
            f("uptime_s", ".2f"),
            str(int(rec["flight_state"])),
            str(int(rec["battery_mv"])),
            str(int(rec["vbus_mv"])),
            "" if pct is None else str(int(pct)),
            f("alt_m", ".2f"),
            f("peak_m", ".2f"),
            f("accel_g", ".3f"),
        ]
    ) + "\n"


def parse_log_line(line: str, now_ms: int | None = None) -> dict | None:
    """Parse a row of a ``--record`` CSV log back into a telemetry record."""
    text = line.strip()
    if not text or text.startswith("#") or text.startswith("uptime_s,"):
        return None
    if now_ms is None:
        now_ms = int(time.time() * 1000)
    parts = [p.strip() for p in text.split(",")]
    if len(parts) < 8:
        return None
    try:
        uptime_s = None if parts[0] == "" else float(parts[0])
        flight_state = int(parts[1])
        battery_mv = int(float(parts[2]))
        vbus_mv = int(float(parts[3]))
        pct = None if parts[4] == "" else int(float(parts[4]))
        alt_m = None if parts[5] == "" else float(parts[5])
        peak_m = None if parts[6] == "" else float(parts[6])
        accel_g = None if parts[7] == "" else float(parts[7])
    except ValueError:
        return None
    if not 0 <= flight_state <= 5:
        return None
    return {
        "type": "telemetry",
        "t": now_ms,
        "flight_state": flight_state,
        "battery_mv": battery_mv,
        "vbus_mv": vbus_mv,
        "battery_percent": pct,
        "alt_m": alt_m,
        "peak_m": peak_m,
        "accel_g": accel_g,
        "uptime_s": None if uptime_s is None else round(uptime_s, 2),
    }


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
        }

    def _enter(self, state: int) -> None:
        self.state = state
        self.state_t = 0.0


# --------------------------------------------------------------------------
# Hub: fan-out of events to all connected browsers (SSE)
# --------------------------------------------------------------------------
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
        self._record_lock = threading.Lock()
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
            if self._record_file:
                self._record_file.close()
                self._record_file = None

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=512)
        with self._lock:
            self._clients.append(q)
            q.put_nowait(self._last_status)
            if self._last_telemetry is not None:
                q.put_nowait(self._last_telemetry)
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
            self._last_status = msg
            clients = list(self._clients)
        self._broadcast(msg, clients)

    def publish(self, rec: dict) -> None:
        if rec.get("type") != "telemetry":
            return
        with self._lock:
            self._last_telemetry = rec
            clients = list(self._clients)
            rec_file = self._record_file
        if rec_file is not None:
            with self._record_lock:
                if self._record_file is not None:
                    self._record_file.write(record_to_log_line(rec))
                    self._record_file.flush()
        self._broadcast(rec, clients)

    def _broadcast(self, msg: dict, clients: list[queue.Queue]) -> None:
        for q in clients:
            try:
                q.put_nowait(msg)
            except queue.Full:
                # Slow browser: drop its oldest event and try once more.
                try:
                    q.get_nowait()
                    q.put_nowait(msg)
                except (queue.Empty, queue.Full):
                    pass


# --------------------------------------------------------------------------
# Telemetry sources
# --------------------------------------------------------------------------
def run_gs_source(hub: Hub, host: str, port: int, stop: threading.Event) -> None:
    """Read CSV lines from the ground station TCP server, reconnecting forever."""
    last_detail = ""
    while not stop.is_set():
        hub.publish_status("gs", "connecting", f"Connecting to ground station {host}:{port}")
        try:
            with socket.create_connection((host, port), timeout=4.0) as sock:
                sock.settimeout(0.5)
                hub.publish_status("gs", "connected", f"Connected to ground station {host}:{port}")
                buf = b""
                while not stop.is_set():
                    try:
                        chunk = sock.recv(1024)
                    except socket.timeout:
                        continue
                    if not chunk:
                        break
                    buf += chunk
                    while b"\n" in buf:
                        raw, buf = buf.split(b"\n", 1)
                        rec = parse_telemetry_line(raw.decode("ascii", "replace"))
                        if rec is not None:
                            hub.publish(rec)
                last_detail = "Ground station closed the connection"
                hub.publish_status("gs", "disconnected", last_detail)
        except OSError as exc:
            last_detail = f"Ground station not reachable at {host}:{port} ({exc})"
            hub.publish_status("gs", "disconnected", last_detail)
        stop.wait(2.0)
    _ = last_detail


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
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        hub.publish_status("replay", "disconnected", f"Cannot read {path}: {exc}")
        return
    hub.publish_status("replay", "connected", f"Replaying {Path(path).name}")
    prev_uptime: float | None = None
    first = True
    for line in lines:
        if stop.is_set():
            return
        rec = parse_log_line(line)
        if rec is None:
            continue
        uptime = rec.get("uptime_s")
        if not first:
            if uptime is not None and prev_uptime is not None:
                dt = uptime - prev_uptime
                stop.wait(dt if 0.0 < dt <= max_gap else 0.5)
            else:
                stop.wait(0.5)
        if stop.is_set():
            return
        hub.publish(rec)
        first = False
        prev_uptime = uptime if uptime is not None else prev_uptime
    hub.publish_status("replay", "finished", f"Replay of {Path(path).name} finished")


# --------------------------------------------------------------------------
# HTTP server
# --------------------------------------------------------------------------
def make_handler(hub: Hub, stop: threading.Event):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "LaunchDashboard/1.0"

        def log_message(self, fmt: str, *args) -> None:  # keep console quiet
            return

        def do_GET(self) -> None:  # noqa: N802 (http.server naming)
            path = self.path.split("?", 1)[0]
            if path in ("/", "/index.html"):
                try:
                    body = INDEX_HTML.read_bytes()
                except OSError:
                    self._send(500, b"index.html missing next to dashboard.py\n")
                    return
                self._send(200, body, "text/html; charset=utf-8")
            elif path == "/events":
                self._sse()
            elif path == "/healthz":
                payload = {
                    "ok": True,
                    "clients": hub.client_count(),
                    "status": hub._last_status,  # noqa: SLF001 (internal read)
                }
                self._send(200, json.dumps(payload).encode("utf-8"), "application/json")
            else:
                self._send(404, b"not found\n", "text/plain; charset=utf-8")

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
    p.add_argument("--bind", default="127.0.0.1", help="HTTP bind address (default 127.0.0.1)")
    p.add_argument("--http-port", type=int, default=8080, help="HTTP port for the dashboard (default 8080)")
    p.add_argument("--demo", action="store_true", help="serve a synthetic demo flight instead of the ground station")
    p.add_argument("--replay", metavar="CSV", help="replay a CSV recorded with --record instead of the ground station")
    p.add_argument("--record", metavar="CSV", help="append all telemetry to this CSV log file")
    p.add_argument("--no-browser", action="store_true", help="do not open the dashboard in the default browser")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    stop = threading.Event()
    hub = Hub(record_path=args.record)

    if args.demo:
        source_thread = threading.Thread(target=run_demo_source, args=(hub, stop), name="demo-source", daemon=True)
    elif args.replay:
        source_thread = threading.Thread(
            target=run_replay_source, args=(hub, args.replay, stop), name="replay-source", daemon=True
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

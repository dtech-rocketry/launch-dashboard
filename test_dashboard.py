#!/usr/bin/env python3
"""Tests for the launch-dashboard bridge (stdlib unittest only).

Run:  python test_dashboard.py -v
"""

from __future__ import annotations

import http.client
import json
import queue
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import dashboard  # noqa: E402


def free_port() -> int:
    # Pick a random high port outside common Windows excluded ranges.
    import random

    for _ in range(50):
        port = random.randint(20000, 45000)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class ParseTests(unittest.TestCase):
    def test_base_4_column_line(self):
        rec = dashboard.parse_telemetry_line("0,4000,5090,87")
        self.assertIsNotNone(rec)
        self.assertEqual(rec["flight_state"], 0)
        self.assertEqual(rec["battery_mv"], 4000)
        self.assertEqual(rec["vbus_mv"], 5090)
        self.assertEqual(rec["battery_percent"], 87)
        self.assertIsNone(rec["alt_m"])
        self.assertIsNone(rec["uptime_s"])

    def test_unknown_percent_sentinel(self):
        rec = dashboard.parse_telemetry_line("0,0,5090,-1")
        self.assertIsNotNone(rec)
        self.assertIsNone(rec["battery_percent"])

    def test_extended_8_column_line(self):
        rec = dashboard.parse_telemetry_line("3,4100,0,95,120.55,121.20,0.012,42.75")
        self.assertIsNotNone(rec)
        self.assertEqual(rec["flight_state"], 3)
        self.assertAlmostEqual(rec["alt_m"], 120.55)
        self.assertAlmostEqual(rec["peak_m"], 121.20)
        self.assertAlmostEqual(rec["accel_g"], 0.012)
        self.assertAlmostEqual(rec["uptime_s"], 42.75)
        self.assertIsNone(rec["baro_m"])
        self.assertIsNone(rec["rssi_dbm"])

    FULL_LINE = (
        "0,0,5070,-1,0.00,0.00,0.000,31,0.25,18.49,992.02,1,9,8,"
        "37.4628296,-122.2584305,130.0,5090,0,1,1,1,0,0,-13.0,13.75"
    )

    def test_full_26_column_line(self):
        rec = dashboard.parse_telemetry_line(self.FULL_LINE)
        self.assertIsNotNone(rec)
        self.assertEqual(rec["flight_state"], 0)
        self.assertEqual(rec["vbus_mv"], 5070)
        self.assertIsNone(rec["battery_percent"])
        self.assertAlmostEqual(rec["uptime_s"], 31.0)
        self.assertAlmostEqual(rec["baro_m"], 0.25)
        self.assertAlmostEqual(rec["temp_c"], 18.49)
        self.assertAlmostEqual(rec["press_hpa"], 992.02)
        self.assertEqual(rec["gps_fix"], 1)
        self.assertEqual(rec["gps_sats"], 9)
        self.assertEqual(rec["gps_view"], 8)
        self.assertAlmostEqual(rec["lat"], 37.4628296)
        self.assertAlmostEqual(rec["lon"], -122.2584305)
        self.assertAlmostEqual(rec["gps_alt_m"], 130.0)
        self.assertEqual(rec["vsys_mv"], 5090)
        self.assertIs(rec["imu_ok"], False)
        self.assertIs(rec["bme_ok"], True)
        self.assertIs(rec["pmu_ok"], True)
        self.assertIs(rec["lora_ok"], True)
        self.assertEqual(rec["enc_count"], 0)
        self.assertIs(rec["motor_on"], False)
        self.assertAlmostEqual(rec["rssi_dbm"], -13.0)
        self.assertAlmostEqual(rec["snr_db"], 13.75)

    def test_binary_with_link_6_column_line(self):
        rec = dashboard.parse_telemetry_line("2,4100,5000,95,-72.5,8.25")
        self.assertIsNotNone(rec)
        self.assertEqual(rec["flight_state"], 2)
        self.assertEqual(rec["battery_percent"], 95)
        self.assertIsNone(rec["alt_m"])
        self.assertAlmostEqual(rec["rssi_dbm"], -72.5)
        self.assertAlmostEqual(rec["snr_db"], 8.25)

    def test_short_ascii_with_link_10_column_line(self):
        rec = dashboard.parse_telemetry_line("3,4100,0,95,120.55,121.20,0.012,42.75,-80.0,5.5")
        self.assertIsNotNone(rec)
        self.assertAlmostEqual(rec["alt_m"], 120.55)
        self.assertAlmostEqual(rec["uptime_s"], 42.75)
        self.assertAlmostEqual(rec["rssi_dbm"], -80.0)
        self.assertAlmostEqual(rec["snr_db"], 5.5)
        self.assertIsNone(rec["baro_m"])

    def test_full_line_round_trip(self):
        rec = dashboard.parse_telemetry_line(self.FULL_LINE)
        line = dashboard.telemetry_to_csv(rec)
        rec2 = dashboard.parse_telemetry_line(line.strip())
        self.assertIsNotNone(rec2)
        for key in ("flight_state", "vbus_mv", "gps_fix", "gps_sats", "vsys_mv", "enc_count"):
            self.assertEqual(rec[key], rec2[key], key)
        self.assertAlmostEqual(rec["lat"], rec2["lat"], places=6)
        self.assertAlmostEqual(rec["rssi_dbm"], rec2["rssi_dbm"])
        self.assertAlmostEqual(rec["baro_m"], rec2["baro_m"])

    def test_record_log_round_trip_full(self):
        rec = dashboard.parse_telemetry_line(self.FULL_LINE)
        row = dashboard.record_to_log_line(rec)
        self.assertEqual(len(row.strip().split(",")), 29)
        back = dashboard.parse_log_line(row)
        self.assertEqual(back["gps_fix"], 1)
        self.assertEqual(back["gps_sats"], 9)
        self.assertAlmostEqual(back["temp_c"], 18.49)
        self.assertAlmostEqual(back["lat"], 37.4628296, places=6)
        self.assertIs(back["imu_ok"], False)
        self.assertIs(back["bme_ok"], True)
        self.assertAlmostEqual(back["rssi_dbm"], -13.0)
        self.assertAlmostEqual(back["snr_db"], 13.75)

    LINE_29 = FULL_LINE.rsplit(",", 2)[0] + ",3.4,-1.8,120.5,-13.0,13.75"

    def test_29_column_line_with_attitude(self):
        rec = dashboard.parse_telemetry_line(self.LINE_29)
        self.assertIsNotNone(rec)
        self.assertAlmostEqual(rec["roll_deg"], 3.4)
        self.assertAlmostEqual(rec["pitch_deg"], -1.8)
        self.assertAlmostEqual(rec["yaw_deg"], 120.5)
        self.assertAlmostEqual(rec["rssi_dbm"], -13.0)
        self.assertAlmostEqual(rec["snr_db"], 13.75)
        self.assertEqual(rec["gps_fix"], 1)
        # round-trips through the CSV encoder and the 29-column log format
        rec2 = dashboard.parse_telemetry_line(dashboard.telemetry_to_csv(rec).strip())
        self.assertAlmostEqual(rec2["yaw_deg"], 120.5)
        self.assertAlmostEqual(rec2["rssi_dbm"], -13.0)
        back = dashboard.parse_log_line(dashboard.record_to_log_line(rec))
        self.assertAlmostEqual(back["pitch_deg"], -1.8)
        self.assertAlmostEqual(back["snr_db"], 13.75)

    def test_26_column_line_has_no_attitude(self):
        rec = dashboard.parse_telemetry_line(self.FULL_LINE)
        self.assertIsNone(rec["roll_deg"])
        self.assertIsNone(rec["yaw_deg"])

    def test_fast_binary_line_parses(self):
        # $F,uptime_ms,state,alt,peak,accel,roll,pitch,yaw,rssi,snr,flags
        # flags 0x13 = imu_ok(1) | gps_fix=1 (2) | lora_ok (16)
        rec = dashboard.parse_fast_line("$F,41250,2,34.6,35.2,0.412,12,-7,140,-92.5,6.25,19")
        self.assertIsNotNone(rec)
        self.assertEqual(rec["flight_state"], 2)
        self.assertAlmostEqual(rec["uptime_s"], 41.25)
        self.assertAlmostEqual(rec["alt_m"], 34.6)
        self.assertAlmostEqual(rec["peak_m"], 35.2)
        self.assertAlmostEqual(rec["accel_g"], 0.412)
        self.assertEqual((rec["roll_deg"], rec["pitch_deg"], rec["yaw_deg"]), (12.0, -7.0, 140.0))
        self.assertAlmostEqual(rec["rssi_dbm"], -92.5)
        self.assertAlmostEqual(rec["snr_db"], 6.25)
        self.assertIs(rec["imu_ok"], True)
        self.assertEqual(rec["gps_fix"], 1)
        self.assertIs(rec["lora_ok"], True)
        # fields not carried by the fast frame are absent (overlaid by the caller)
        self.assertNotIn("battery_mv", rec)
        self.assertIsNone(dashboard.parse_fast_line("$F,1,9,0,0,0,0,0,0,0,0,0"))
        self.assertIsNone(dashboard.parse_fast_line("$F,1,2"))

    def test_fc_actions_use_calibrate(self):
        self.assertEqual(dashboard.FC_ACTIONS["zero"], ["calibrate"])

    def test_rejects_garbage(self):
        for line in ["", "   ", "hello world", "0,1,2", "9,0,0,0", "x,1,2,3", "nan,0,0,0"]:
            self.assertIsNone(dashboard.parse_telemetry_line(line), line)

    def test_ignores_log_header_and_comments(self):
        self.assertIsNone(dashboard.parse_telemetry_line(dashboard.CSV_HEADER.strip()))
        self.assertIsNone(dashboard.parse_telemetry_line("# comment"))

    def test_csv_round_trip(self):
        rec = dashboard.parse_telemetry_line("2,4100,5000,95")
        line = dashboard.telemetry_to_csv(rec)
        self.assertEqual(line, "2,4100,5000,95\n")
        rec2 = dashboard.parse_telemetry_line("2,4100,5000,95,10.5,11.0,3.5,7.25")
        self.assertEqual(dashboard.telemetry_to_csv(rec2), "2,4100,5000,95,10.50,11.00,3.500,7.25\n")

    def test_record_log_round_trip(self):
        rec = dashboard.parse_telemetry_line("4,4050,0,88,87.32,90.75,-0.40,31.5")
        row = dashboard.record_to_log_line(rec)
        back = dashboard.parse_log_line(row)
        self.assertIsNotNone(back)
        self.assertEqual(back["flight_state"], 4)
        self.assertEqual(back["battery_mv"], 4050)
        self.assertAlmostEqual(back["alt_m"], 87.32)
        self.assertAlmostEqual(back["accel_g"], -0.4)
        self.assertAlmostEqual(back["uptime_s"], 31.5)

    def test_record_log_handles_missing_fields(self):
        rec = dashboard.parse_telemetry_line("0,0,5090,-1")
        row = dashboard.record_to_log_line(rec)
        back = dashboard.parse_log_line(row)
        self.assertIsNotNone(back)
        self.assertIsNone(back["battery_percent"])
        self.assertIsNone(back["alt_m"])
        self.assertIsNone(back["uptime_s"])
        self.assertEqual(back["vbus_mv"], 5090)


class DemoFlightTests(unittest.TestCase):
    def test_full_flight_profile(self):
        flight = dashboard.DemoFlight()
        seen = []
        max_alt = 0.0
        max_accel = 0.0
        t = 0.0
        while t < 45.0:
            rec = flight.step(0.05)
            t += 0.05
            if not seen or seen[-1] != rec["flight_state"]:
                seen.append(rec["flight_state"])
            max_alt = max(max_alt, rec["alt_m"])
            max_accel = max(max_accel, abs(rec["accel_g"]))
            if len(seen) >= 6 and rec["flight_state"] == 5:
                break
        self.assertEqual(seen[:6], [0, 1, 2, 3, 4, 5])
        self.assertAlmostEqual(max_alt, 152.0, delta=6.0)
        self.assertGreater(max_accel, 2.5)
        # telemetry record shape
        expected_keys = {
            "type", "t", "flight_state", "battery_mv", "vbus_mv", "battery_percent",
            "alt_m", "peak_m", "accel_g", "uptime_s", "baro_m", "temp_c", "press_hpa",
            "gps_fix", "gps_sats", "gps_view", "lat", "lon", "gps_alt_m", "vsys_mv",
            "imu_ok", "bme_ok", "pmu_ok", "lora_ok", "enc_count", "motor_on",
            "rssi_dbm", "snr_db", "roll_deg", "pitch_deg", "yaw_deg",
        }
        self.assertEqual(set(rec), expected_keys)
        self.assertEqual(rec["gps_fix"], 1)
        self.assertGreater(rec["gps_sats"], 0)
        self.assertLess(rec["rssi_dbm"], 0)
        self.assertGreater(rec["temp_c"], 0)
        self.assertGreater(rec["press_hpa"], 900)

    def test_loops_back_to_idle(self):
        flight = dashboard.DemoFlight()
        reached_landed = False
        restarted = False
        for _ in range(int(60 / 0.1)):
            rec = flight.step(0.1)
            if rec["flight_state"] == 5:
                reached_landed = True
            elif reached_landed and rec["flight_state"] == 0:
                restarted = True
                break
        self.assertTrue(reached_landed)
        self.assertTrue(restarted)


class HubTests(unittest.TestCase):
    def test_publish_and_subscribe(self):
        hub = dashboard.Hub()
        q = hub.subscribe()
        first = q.get(timeout=1)
        self.assertEqual(first["type"], "status")
        hub.publish_status("gs", "connected", "Connected to ground station 1.2.3.4:5005")
        msg = q.get(timeout=1)
        self.assertEqual(msg["state"], "connected")
        hub.publish({"type": "telemetry", "flight_state": 1, "battery_mv": 4000, "vbus_mv": 5000,
                     "battery_percent": 80, "alt_m": 1.0, "peak_m": 1.0, "accel_g": 0.0, "uptime_s": 2.0})
        msg = q.get(timeout=1)
        self.assertEqual(msg["type"], "telemetry")
        self.assertEqual(msg["flight_state"], 1)
        hub.unsubscribe(q)
        self.assertEqual(hub.client_count(), 0)
        hub.close()

    def test_late_subscriber_gets_last_telemetry(self):
        hub = dashboard.Hub()
        hub.publish({"type": "telemetry", "flight_state": 2, "battery_mv": 4000, "vbus_mv": 5000,
                     "battery_percent": 80, "alt_m": 5.0, "peak_m": 5.0, "accel_g": 1.5, "uptime_s": 3.0})
        q = hub.subscribe()
        got = [q.get(timeout=1), q.get(timeout=1)]
        self.assertEqual(got[0]["type"], "status")
        self.assertEqual(got[1]["type"], "telemetry")
        hub.close()

    def test_record_file(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "rec.csv"
            hub = dashboard.Hub(record_path=str(path))
            hub.publish(dashboard.parse_telemetry_line("0,4000,5090,87"))
            hub.publish(dashboard.parse_telemetry_line("1,4000,5090,87,2.5,2.5,0.10,9.90"))
            hub.close()
            lines = path.read_text(encoding="utf-8").splitlines()
            self.assertEqual(lines[0], dashboard.CSV_HEADER.strip())
            self.assertEqual(len(lines), 3)
            self.assertTrue(lines[1].startswith(",0,4000,5090,87"))
            back = dashboard.parse_log_line(lines[2])
            self.assertIsNotNone(back)
            self.assertAlmostEqual(back["uptime_s"], 9.9)
            self.assertEqual(back["flight_state"], 1)


class SourceTests(unittest.TestCase):
    def test_gs_source_reads_lines_and_reports_status(self):
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        port = srv.getsockname()[1]

        def serve():
            conn, _ = srv.accept()
            conn.sendall(b"0,4000,5090,87\n1,4010,5090,86,1.5,1.5,0.10,5.00\n")
            time.sleep(0.2)
            conn.close()

        t = threading.Thread(target=serve, daemon=True)
        t.start()
        hub = dashboard.Hub()
        stop = threading.Event()
        src = threading.Thread(target=dashboard.run_gs_source, args=(hub, "127.0.0.1", port, stop), daemon=True)
        src.start()
        q = hub.subscribe()
        statuses = []
        telemetry = []
        deadline = time.time() + 4.0
        while time.time() < deadline and len(telemetry) < 2:
            try:
                msg = q.get(timeout=0.2)
            except queue.Empty:
                continue
            if msg["type"] == "status":
                statuses.append((msg["source"], msg["state"]))
            elif msg["type"] == "telemetry":
                telemetry.append(msg)
        stop.set()
        srv.close()
        self.assertIn(("gs", "connected"), statuses)
        self.assertEqual([m["flight_state"] for m in telemetry], [0, 1])
        self.assertAlmostEqual(telemetry[1]["alt_m"], 1.5)
        hub.close()

    def test_replay_source(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "flight.csv"
            path.write_text(
                dashboard.CSV_HEADER
                + ",0,4000,0,90,0.0,0.0,0.00,0.10,21.50,1013.00,0,0,0,0.0,0.0,0.0,5000,1,1,1,1,0,0,-70.0,9.00\n"
                + ",1,4000,0,90,0.5,0.5,0.10,0.40,21.50,1012.90,1,8,12,37.4852,-122.2270,5.7,5000,1,1,1,1,0,0,-71.5,8.50\n"
                + ",2,3990,0,89,3.0,3.0,2.50,2.90,21.40,1012.90,1,9,12,37.4852,-122.2270,8.2,5000,1,1,1,1,0,0,-72.0,8.25\n",
                encoding="utf-8",
            )
            hub = dashboard.Hub()
            stop = threading.Event()
            t = threading.Thread(target=dashboard.run_replay_source, args=(hub, str(path), stop), daemon=True)
            t.start()
            q = hub.subscribe()
            telemetry = []
            finished = False
            deadline = time.time() + 4.0
            while time.time() < deadline:
                try:
                    msg = q.get(timeout=0.2)
                except queue.Empty:
                    continue
                if msg["type"] == "telemetry":
                    telemetry.append(msg)
                elif msg["type"] == "status" and msg["state"] == "finished":
                    finished = True
                    break
            t.join(timeout=1)
            self.assertEqual([m["flight_state"] for m in telemetry], [0, 1, 2])
            self.assertTrue(finished)
            hub.close()


class HttpTests(unittest.TestCase):
    def test_demo_bridge_serves_page_and_sse(self):
        port = free_port()
        proc = subprocess.Popen(
            [sys.executable, str(HERE / "dashboard.py"), "--demo", "--no-browser",
             "--bind", "127.0.0.1", "--http-port", str(port)],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        try:
            deadline = time.time() + 10
            html = None
            last_err: Exception | None = None
            while time.time() < deadline:
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1) as resp:
                        html = resp.read().decode("utf-8")
                    break
                except (OSError, http.client.HTTPException) as exc:  # server may still be starting
                    last_err = exc
                    time.sleep(0.2)
            self.assertIsNotNone(html, f"server did not start: {last_err!r}")
            self.assertIn('id="root"', html)

            m_js = re.search(r'src="\./(assets/[^"]+\.js)"', html)
            self.assertIsNotNone(m_js, "no built JS asset referenced in dist/index.html")
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/{m_js.group(1)}", timeout=5) as resp:
                js = resp.read()
            self.assertGreater(len(js), 100000, "JS bundle not served")

            m_css = re.search(r'href="\./(assets/[^"]+\.css)"', html)
            self.assertIsNotNone(m_css, "no built CSS asset referenced in dist/index.html")
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/{m_css.group(1)}", timeout=5) as resp:
                css = resp.read()
            self.assertGreater(len(css), 1000, "CSS bundle not served")

            with urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=2) as resp:
                health = json.loads(resp.read())
            self.assertTrue(health["ok"])
            self.assertFalse(health["recording"])
            for name in ["rocket.json", "rocket.bin", *(f"flap-{i}.bin" for i in range(4))]:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/models/{name}", timeout=3) as model:
                    self.assertGreater(len(model.read()), 50)

            # Read a few SSE messages.
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/events", timeout=4) as resp:
                self.assertTrue(resp.headers["Content-Type"].startswith("text/event-stream"))
                seen_status = seen_telemetry = False
                start = time.time()
                while time.time() - start < 4.0 and not (seen_status and seen_telemetry):
                    line = resp.readline().decode("utf-8")
                    if not line.startswith("data: "):
                        continue
                    msg = json.loads(line[6:])
                    if msg["type"] == "status" and msg["state"] == "connected":
                        seen_status = True
                    elif msg["type"] == "telemetry":
                        seen_telemetry = True
                        self.assertIn("alt_m", msg)
                self.assertTrue(seen_status, "no connected status event")
                self.assertTrue(seen_telemetry, "no telemetry event")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            if proc.stdout:
                proc.stdout.close()


class CalibrationTests(unittest.TestCase):
    usb = b"$FC,IDLE,LIVE,0,0,0,4,5,4,95,23000,1,1,1,0,0,0,-50,9,0,0,0,0,0\r\n"
    reply = (b"[CAL] start: keep still\n[CAL] IMU: |g|=1.001 g, gyro bias (0 0 0)\n"
             b"[CAL] BARO: pad pressure 1012.30 hPa\n[CAL] done: applied\n")

    def test_reply_requires_both_sensors(self):
        ser = Mock()
        ser.read.side_effect = [self.reply[:24], self.reply[24:]]
        self.assertTrue(dashboard.calibration_reply(ser)[0])
        for missing in (b"gyro bias", b"pad pressure"):
            ser = Mock()
            ser.read.return_value = self.reply.replace(missing, b"no data")
            self.assertFalse(dashboard.calibration_reply(ser)[0])
        self.assertFalse(dashboard.calibration_reply(ser, timeout=0)[0])

    @patch.object(dashboard, "WinSerialPort")
    def test_usb_guard(self, port):
        for bad in (self.usb.replace(b"LIVE", b"SIM"), self.usb.replace(b"IDLE", b"ARMED")):
            port.return_value.read.return_value = bad
            self.assertFalse(dashboard.run_fc_action("test", "calibrate")[0])
            port.return_value.write.assert_not_called()
        port.return_value.read.side_effect = [self.usb, self.reply]
        self.assertTrue(dashboard.run_fc_action("test", "calibrate")[0])
        port.return_value.write.assert_called_once_with(b"calibrate\n")

    def test_no_command_on_unavailable_or_stale_feed(self):
        hub = dashboard.Hub()
        hub.fc_port = "test"
        for source in ("demo", "replay", "gs"):
            hub.publish_status(source, "connected", "")
            hub.publish(dict(type="telemetry", imu_ok=True, bme_ok=True, flight_state=0))
            self.assertEqual(bool(dashboard.calibration_guard(hub)), source != "gs")
        hub.last_received -= 5
        self.assertTrue(dashboard.calibration_guard(hub))

    def test_compact_angle_branch(self):
        feed = dashboard.GroundFeed()
        line = "$F,200,0,0,0,0,106,4,-106,-55,7,17"
        self.assertIsNone(feed.parse(line, 1)["yaw_deg"])
        feed.full = dict(t=10, roll_deg=-149, pitch_deg=3, yaw_deg=148)
        r = feed.parse(line, 50)
        self.assertEqual((r["roll_deg"], r["pitch_deg"], r["yaw_deg"]), (-150, 4, 150))
        self.assertIsNone(feed.parse(line, 1300)["yaw_deg"])


class FeedTests(unittest.TestCase):
    def test_recording_v1(self):
        import dashboard as d
        header, *rows = (HERE / "contracts" / "recording-v1.csv").read_text().splitlines()
        self.assertEqual(header, d.CSV_HEADER.strip())
        for row in rows:
            self.assertEqual(d.record_to_log_line(d.parse_log_line(row)).strip(), row)


    def test_expiry_and_log_round_trip(self):
        import dashboard as d
        feed = d.GroundFeed()
        line = "$F,100,1,0,0,0,1,2,3,-65,9,17"
        self.assertIsNone(feed.parse(line, 10)["battery_mv"])
        feed.parse("1,4100,5000,85", 100)
        self.assertEqual(feed.parse(line, 300)["battery_mv"], 4100)
        old = feed.parse(line, 3100)
        self.assertIsNone(old["battery_mv"])
        self.assertIsNone(d.parse_log_line(d.record_to_log_line(old))["battery_mv"])
        self.assertIsNone(feed.parse("1.4,4100,5000,85"))
        self.assertIsNone(feed.parse("inf,4100,5000,85"))


if __name__ == "__main__":
    unittest.main(verbosity=2)

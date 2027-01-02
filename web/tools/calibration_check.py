"""End-to-end calibration check using a local server and a fake USB flight computer."""
from pathlib import Path
import sys
import threading
import time
from unittest.mock import patch
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import dashboard
from test_dashboard import CalibrationTests

stop = threading.Event()
applied = threading.Event()
hub = dashboard.Hub()
radio = "--radio" in sys.argv
if radio:
    sys.argv.remove("--radio")
    from test_pad_radio import KEY, BEACON, REQUEST, ACK
    hub.pad_link = dashboard.PadLink(KEY)
else:
    hub.fc_port = "fake"
hub.publish_status("gs", "connected", "Test fixture")


class FakePort:
    def __init__(self, port, baud):
        assert port == "fake"

    def discard_input(self):
        pass

    def write(self, data):
        assert data == b"calibrate\n"
        applied.set()

    def read(self, size):
        return CalibrationTests.reply if applied.is_set() else CalibrationTests.usb

    def close(self):
        pass


def stream():
    start = time.monotonic()
    while not stop.wait(.1):
        if radio:
            sent = []
            hub.pad_link.pump(sent.append)
            if sent:
                assert sent == [(REQUEST + "\n").encode()]
                applied.set()
                hub.pad_link.accept(ACK)
            elif not applied.is_set():
                hub.pad_link.accept(BEACON)
        value = 0 if applied.is_set() else 6
        hub.publish(dict(type="telemetry", t=int(time.time()*1000), flight_state=0,
                         imu_ok=True, bme_ok=True, uptime_s=time.monotonic()-start,
                         alt_m=value, roll_deg=value, pitch_deg=value, yaw_deg=value))


if __name__ == "__main__":
    with patch.object(dashboard, "WinSerialPort", FakePort), dashboard.ThreadingHTTPServer(
        ("127.0.0.1", 0), dashboard.make_handler(hub, stop)
    ) as server:
        threading.Thread(target=stream, daemon=True).start()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as engine:
                browser = engine.chromium.launch(channel="msedge", args=["--enable-unsafe-swiftshader"])
                page = browser.new_page()
                page.set_default_timeout(10000)
                page.on("dialog", lambda prompt: prompt.accept())
                page.goto(f"http://127.0.0.1:{server.server_port}")
                page.get_by_text("Pad zero", exact=True).click()
                page.get_by_text("IMU & pad zero / " + ("LoRa" if radio else "USB"), exact=False).first.wait_for()
                page.get_by_role("button", name="Calibrate IMU & zero pad").click()
                page.get_by_text("Zero observed at", exact=False).wait_for()
                if len(sys.argv)>1:
                    page.screenshot(path=sys.argv[1])
                assert applied.is_set()
                browser.close()
                print("Mock calibration verified")
        finally:
            stop.set()
            server.shutdown()

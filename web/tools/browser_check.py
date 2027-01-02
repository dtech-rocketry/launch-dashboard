"""Optional browser smoke test. Run with Playwright and Microsoft Edge installed."""
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]


def exercise(page, server, url, folder):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(8000)
    page.goto(url + "#demo")
    assert page.locator("header > svg, header h1, header .sub, header > b").count() == 0
    page.get_by_text("Demo flight", exact=True).wait_for()
    page.get_by_text("Simulation", exact=True).wait_for()
    page.get_by_text("RECEIVING", exact=True).wait_for()
    page.get_by_text("Pad zero", exact=True).click()
    assert page.get_by_role("button", name="Calibrate IMU & zero pad").is_disabled()
    page.get_by_role("button", name="Close").click()
    page.wait_for_timeout(1200)
    for width, height in [(1920, 1080), (1366, 650), (1280, 720), (1000, 600), (390, 844)]:
        page.set_viewport_size(dict(width=width, height=height))
        page.wait_for_timeout(180)
        assert page.evaluate("document.documentElement.scrollWidth") == width
        if width >= 1000:
            assert page.evaluate("document.documentElement.scrollHeight") == height
    page.set_viewport_size(dict(width=1280, height=720))
    for layout in ["Instrument", "Terminal", "Orbital"]:
        page.get_by_label("Workspace",exact=True).select_option(layout)
        page.get_by_title("Session tools").click()
        page.get_by_label("Systems dock").select_option("Left")
        page.get_by_title("Close").click()
        assert page.locator(".systems").bounding_box()["x"] < 5
        assert page.evaluate("document.documentElement.scrollWidth") == 1280
    page.get_by_role("button", name="Brakes", exact=True).click()
    page.get_by_role("button", name="Preview", exact=True).click()
    page.get_by_label("Preview flap angle").fill("65")
    page.wait_for_function("document.querySelector('.craft canvas').dataset.brakeAngle === '65.00'")
    assert page.locator(".craft canvas").get_attribute("data-flaps") == "4"
    page.get_by_role("button", name="End preview").click()
    page.wait_for_function("document.querySelector('.craft canvas').dataset.brakeAngle === 'unknown'")
    page.get_by_role("button", name="Brakes", exact=True).click()
    page.get_by_role("button", name="Labels").click()
    page.get_by_role("button", name="Section").click()
    page.wait_for_function("document.querySelector('.leaders path').hasAttribute('d')")
    page.keyboard.press("ArrowLeft")
    page.get_by_text("Return to feed").wait_for()
    page.keyboard.press("Escape")
    page.get_by_title("Toggle daylight").click()
    page.get_by_title("Toggle wireframe").click()
    page.get_by_title("Play or pause").click()
    page.get_by_text("Return to feed").click()
    with page.expect_download() as saved:
        page.get_by_title("Download retained CSV").click()
    path = Path(folder) / "check.csv"
    saved.value.save_as(path)
    page.locator("input[type=file]").set_input_files(path)
    page.get_by_text("Return to feed").wait_for()
    page.get_by_title("Session tools").click()
    page.get_by_text("Compare CSV").click()
    page.locator("input[type=file]").set_input_files(path)
    page.get_by_text("Dashed", exact=False).wait_for()
    page.get_by_text("Return to feed").click()
    page.get_by_text("Demo flight", exact=True).click()
    page.get_by_text("Exit demo").click()
    data = b"uptime_s,flight_state,alt_m,gps_fix,lat,lon\n" + b"".join(
        f"{i/10},{1 if i<2 else 2 if i<8 else 4 if i<20 else 5},{20-i},1,37.{i:06},-122\n".encode()
        for i in range(21) if i != 13
    )
    with page.expect_file_chooser() as chooser:
        page.get_by_text("Open CSV").click()
    chooser.value.set_files(dict(name="landing.csv",mimeType="text/csv",buffer=data))
    page.get_by_text("Return to feed").wait_for()
    page.get_by_label("Review frame").press("End")
    page.get_by_text("Report ready").click()
    with page.expect_download() as report:
        page.get_by_text("Download report").click()
    assert "37.000020" in report.value.path().read_text(encoding="utf8")
    center = page.get_by_label("Center view")
    page.keyboard.press("Control+k")
    page.get_by_label("Find workspace").fill("Events")
    page.keyboard.press("Enter")
    page.get_by_label("Annotation").fill("Review point")
    page.get_by_role("button",name="Bookmark",exact=True).click()
    page.get_by_text("Note / Review point",exact=False).first.wait_for()
    center.select_option("Vehicle")
    for mode in ["Axes","Top","Explode","Flaps","Orbit"]:
        page.get_by_label("CAD view").select_option(mode)
        page.wait_for_timeout(90)
    center.select_option("Preflight")
    page.get_by_text("Checks paused").wait_for()
    center.select_option("Inspector")
    page.get_by_label("Filter telemetry").fill("alt_m")
    page.get_by_text("alt_m",exact=True).first.wait_for()
    center.select_option("Spectator")
    page.locator(".audience strong").wait_for()
    center.select_option("Landing map")
    page.get_by_text("37.000020, -122.000000").first.wait_for()
    with page.expect_popup() as popup:
        page.get_by_title("Open this view on another monitor").click()
    monitor = popup.value
    monitor.set_default_timeout(5000)
    monitor.locator(".map").wait_for()
    center.select_option("Packet loss")
    page.get_by_text("1 estimated missing",exact=False).wait_for()
    page.get_by_label("Review frame").press("Home")
    monitor.get_by_text("37.000000, -122.000000").wait_for()
    monitor.close()
    page.wait_for_timeout(650)
    center.select_option("Vehicle")
    with page.expect_popup() as craft:
        page.get_by_title("Open this view on another monitor").click()
    craft.value.wait_for_function("document.querySelector('.leaders path') && document.querySelector('.craft canvas').width > 320",timeout=6000)
    craft.value.close()
    page.wait_for_timeout(650)
    page.get_by_text("Return to feed").click()
    server.terminate()
    page.get_by_text("DISCONNECTED", exact=False).first.wait_for()
    assert "DISCONNECTED" in page.locator("aside").inner_text()
    assert not errors, errors


if __name__ == "__main__":
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    args = [sys.executable, "dashboard.py", "--demo", "--no-browser", "--http-port", str(port)]
    with subprocess.Popen(args, cwd=ROOT) as server, tempfile.TemporaryDirectory() as folder:
        try:
            for _ in range(30):
                try:
                    with urlopen(url + "/healthz", timeout=1):
                        break
                except OSError:
                    time.sleep(0.1)
            with sync_playwright() as engine:
                browser = engine.chromium.launch(channel="msedge", args=["--enable-unsafe-swiftshader"])
                exercise(browser.new_page(), server, url, folder)
                browser.close()
                print("Browser checks passed")
        finally:
            if server.poll() is None:
                server.terminate()

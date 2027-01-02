"""Paired, single-operation radio calibration. No arbitrary serial command forwarding."""
import hashlib
import hmac
import re
import secrets
import threading
import time
from pathlib import Path


def sign(key: bytes, body: str) -> str:
    return body + hmac.new(key, body.encode("ascii"), hashlib.sha256).hexdigest()[:32]


def read_key(path: Path) -> bytes:
    text = path.read_text(encoding="ascii").strip()
    if not re.fullmatch("[a-f0-9]{64}", text):
        raise ValueError("Expected a 32-byte lowercase hex radio pairing key.")
    return bytes.fromhex(text)


def pair(folder: Path, key_path: Path) -> None:
    if not (folder / "PadRadio.h").exists():
        raise ValueError("Expected the updated FlightComputerSim folder.")
    header = folder / "PadKey.h"
    if header.exists():
        raise FileExistsError("PadKey.h already exists. Keep the matching dashboard key.")
    if not key_path.exists():
        with key_path.open("x", encoding="ascii") as output:
            output.write(secrets.token_hex(32) + "\n")
        key_path.chmod(0o600)
    key = read_key(key_path)
    with header.open("x", encoding="ascii") as output:
        output.write('static const char padKeyHex[] = "' + key.hex() + '";\n')
    header.chmod(0o600)


class PadLink:
    def __init__(self, key):
        self.key = key
        self.lock = threading.Lock()
        self.ready = threading.Event()
        self.reset()

    def reset(self):
        with self.lock:
            self.beacon = None
            self.pending = None
            self.outgoing = None
            self.result = (False, "Radio connection interrupted. Calibration unconfirmed.")
            self.ready.set()

    def accept(self, line):
        if not re.fullmatch(r"DZ1(?:B[a-f0-9]{16}|A[a-f0-9]{16}[YMF])[a-f0-9]{32}", line):
            return False
        if not hmac.compare_digest(sign(self.key, line[:-32]), line):
            return False
        nonce = line[4:20]
        with self.lock:
            if line.startswith("DZ1B"):
                self.beacon = (nonce, time.monotonic())
            elif nonce == self.pending:
                self.result = {
                    "Y": (True, "Flight computer confirmed IMU trim and pad pressure over LoRa."),
                    "M": (False, "Flight computer rejected the stationary sensor check."),
                    "F": (False, "Flight computer reported incomplete sensor calibration."),
                }[line[20]]
                self.pending = None
                self.ready.set()
        return True

    def available(self):
        with self.lock:
            return self.beacon is not None and time.monotonic() - self.beacon[1] < 1.65

    def pump(self, write):
        # Only the thread owning the socket or serial handle writes to it.
        with self.lock:
            if self.outgoing:
                write(self.outgoing)
                self.outgoing = None

    def calibrate(self, timeout=6.0):
        with self.lock:
            if not self.beacon or time.monotonic() - self.beacon[1] >= 1.65:
                return False, "Waiting for a paired IDLE beacon."
            self.pending = self.beacon[0]
            self.beacon = None
            self.ready.clear()
            self.outgoing = (sign(self.key, "DZ1Z" + self.pending) + "\n").encode("ascii")
        confirmed = self.ready.wait(timeout)
        with self.lock:
            self.pending = self.outgoing = None
            if not confirmed:
                return False, "LoRa acknowledgment timed out. Device state unknown. Check readback."
            return self.result


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("sketch", type=Path)
    parser.add_argument("--key", type=Path, default=Path.home() / ".darc-pad.key")
    args = parser.parse_args()
    pair(args.sketch, args.key)
    print("Paired. Keep the key and PadKey.h private. Rebuild the flight computer.")

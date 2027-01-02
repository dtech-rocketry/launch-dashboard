import socket
import threading
import time
import unittest
from unittest.mock import patch
import dashboard as d
from pad_radio import PadLink, sign

KEY = bytes(range(32))
NONCE = "0102030405060708"
BEACON = sign(KEY, "DZ1B"+NONCE)
REQUEST = sign(KEY, "DZ1Z"+NONCE)
ACK = sign(KEY, "DZ1A"+NONCE+"Y")
FULL = "0,4100,5000,90,0,0,0,1,0,20,1012,1,8,9,37,-122,5,5100,1,1,1,1,20,0,0,0,0,-70,8"


class RadioTests(unittest.TestCase):
    def test_pairing_and_ack(self):
        link = PadLink(KEY)
        self.assertFalse(link.accept(sign(bytes(32), "DZ1B"+NONCE)))
        self.assertFalse(link.available())
        self.assertFalse(link.calibrate(.01)[0])
        self.assertTrue(link.accept(BEACON))
        self.assertFalse(link.calibrate(.01)[0])
        self.assertFalse(link.available())
        link.accept(BEACON)
        self.assertTrue(link.available())
        link.reset()
        self.assertFalse(link.available())

    def test_packet_validation(self):
        for result in "YMF":
            link = PadLink(KEY)
            link.accept(BEACON)
            output = []
            thread = threading.Thread(target=lambda: output.append(link.calibrate(1)))
            thread.start()
            def exchange():
                sent = []
                for _ in range(50):
                    link.pump(sent.append)
                    if sent:
                        break
                    time.sleep(.005)
                self.assertEqual(sent, [(REQUEST+"\n").encode()])
                self.assertFalse(link.accept(ACK[:-1]+"!"))
                link.accept(sign(KEY,"DZ1A"+"0"*16+"Y"))
                self.assertFalse(link.ready.is_set())
                link.accept(sign(KEY,"DZ1A"+NONCE+result))
            exchange()
            thread.join()
            self.assertEqual(output[0][0], result=="Y")

    def test_tcp_round_trip(self):
        hub = d.Hub()
        hub.pad_link = PadLink(KEY)
        stop = threading.Event()
        with socket.socket() as gs:
            gs.bind(("127.0.0.1",0))
            gs.listen()
            gs.settimeout(3)
            source = threading.Thread(target=d.run_gs_source,args=(hub,*gs.getsockname(),stop),daemon=True)
            source.start()
            try:
                sock,_=gs.accept()
                with sock:
                    sock.settimeout(3)
                    sock.sendall((FULL+"\n"+BEACON+"\n").encode())
                    for _ in range(100):
                        if hub.pad_link.available():
                            break
                        time.sleep(.01)
                    self.assertEqual(d.calibration_guard(hub),"")
                    results=[]
                    t=threading.Thread(target=lambda:results.append(d.calibrate_pad(hub,"calibrate")))
                    t.start()
                    self.assertEqual(sock.makefile("rb").readline(),(REQUEST+"\n").encode())
                    sock.sendall((ACK+"\n").encode())
                    t.join(2)
                    self.assertTrue(results[0][0])
            finally:
                stop.set()
                source.join(2)

    def test_usb_ground_station(self):
        hub=d.Hub()
        hub.pad_link=PadLink(KEY)
        stop=threading.Event()
        with patch.object(d,"WinSerialPort") as port:
            device=port.return_value
            def read(_):
                if not hub.pad_link.available() and not device.write.called and not hub.pad_link.pending:
                    return (FULL+"\n"+BEACON+"\n").encode()
                if device.write.called:
                    return (ACK+"\n").encode()
                time.sleep(.01)
                return b""
            device.read.side_effect=read
            source=threading.Thread(target=d.run_serial_source,args=(hub,"mock",stop),daemon=True)
            source.start()
            try:
                for _ in range(100):
                    if hub.pad_link.available():
                        break
                    time.sleep(.01)
                self.assertTrue(d.calibrate_pad(hub,"zero")[0])
                device.write.assert_called_once_with((REQUEST+"\n").encode())
            finally:
                stop.set()
                source.join(2)

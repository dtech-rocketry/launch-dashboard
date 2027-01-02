import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.request import Request, urlopen
from urllib.error import HTTPError

import dashboard as d
from test_pad_radio import FULL


class Operations(unittest.TestCase):
    def test_version_and_source(self):
        feed = d.GroundFeed()
        self.assertIsNone(feed.parse("$V,gs-2,fc-2,SIM"))
        self.assertTrue(feed.parse(FULL, 100)["simulated"])
        frame = feed.parse("$F2,1000,0,0,0,0,0,0,0,-72,10,81,65535", 101)
        self.assertEqual(frame["flight_version"], "fc-2")
        self.assertTrue(frame["simulated"])
        self.assertNotIn("flight_version", feed.parse("$F2,5000,0,0,0,0,0,0,0,-72,10,17,0", 4101))

    def test_local_history(self):
        with tempfile.TemporaryDirectory() as folder:
            hub = d.Hub()
            hub.archive = d.Archive(Path(folder))
            stop = threading.Event()
            with d.ThreadingHTTPServer(("127.0.0.1",0),d.make_handler(hub,stop)) as server:
                t = threading.Thread(target=server.serve_forever,daemon=True)
                t.start()
                def get(path="", headers=None):
                    url = f"http://127.0.0.1:{server.server_port}/history" + path
                    with urlopen(Request(url,headers=headers if headers is not None else {"X-Darc-Local":"1"}),timeout=2) as r:
                        return r.read()
                try:
                    Path(folder,"private.csv").write_text("private")
                    hub.publish(dict(d.parse_telemetry_line(FULL),flight_state=1))
                    self.assertEqual(json.loads(get()),[])
                    hub.publish(dict(d.parse_telemetry_line(FULL),flight_state=5))
                    name, = json.loads(get())
                    self.assertTrue(get("/"+name).startswith(b"uptime_s,"))
                    for path, headers in [("",{}),("/private.csv",None),("/../private.csv",None),("",{"Host":"other","X-Darc-Local":"1"})]:
                        with self.assertRaises(HTTPError) as raised:
                            get(path,headers)
                        raised.exception.close()
                finally:
                    stop.set()
                    server.shutdown()
                    t.join()
                    hub.close()

import socket
import tempfile
import threading
import time
import unittest
from pathlib import Path
import dashboard
from link_lab import serve


class LinkLab(unittest.TestCase):
    def test_reconnect(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "fixture.csv")
            path.write_text("uptime_s,flight_state,alt_m\n" + "".join(
                f"{i/50},{2 if i<9 else 5},{i}\n" for i in range(10)))
            with socket.socket() as sock:
                sock.bind(("127.0.0.1",0))
                port=sock.getsockname()[1]
            stop=threading.Event()
            hub=dashboard.Hub()
            hub.archive=dashboard.Archive(Path(tmp,"log"))
            q=hub.subscribe()
            server=threading.Thread(target=serve,args=(path,port,3,3,5),daemon=True)
            source=threading.Thread(target=dashboard.run_gs_source,args=(hub,"127.0.0.1",port,stop),daemon=True)
            server.start()
            source.start()
            received=[]
            connected=0
            try:
                deadline=time.monotonic()+14
                while time.monotonic()<deadline:
                    msg=q.get(timeout=7)
                    if msg.get("state")=="connected":
                        connected+=1
                    if "sequence" in msg:
                        received.append(msg)
                        if msg["flight_state"]==5:
                            break
                self.assertEqual([r["sequence"] for r in received],[0,1,3,4,6,7,9])
                self.assertGreaterEqual(received[2]["t"]-received[1]["t"],3900)
                self.assertEqual(connected,2)
                self.assertTrue(all(r["simulated"] for r in received))
                self.assertFalse(hub.archive.folder.exists())
            finally:
                stop.set()
                source.join(3)
                server.join(1)
                hub.close()

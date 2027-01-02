from pathlib import Path
import tempfile
import unittest
import dashboard as d

LINE = "$F2,12345,2,12.3,15.4,-0.350,172.5,-160.0,90.0,0.0,0.0,81,65535"


class Integration(unittest.TestCase):
    def test_vector(self):
        r = d.GroundFeed().parse(LINE)
        self.assertEqual((r['roll_deg'], r['pitch_deg'], r['simulated'], r['sequence']),
                         (172.5, -160, True, 65535))
        for bad in ['-1', '65536', 'nan', '1,2']:
            self.assertIsNone(d.parse_fast_line(LINE[:-5] + bad))

    def test_archive(self):
        with tempfile.TemporaryDirectory() as tmp:
            hub = d.Hub()
            hub.archive = d.Archive(Path(tmp))
            r = d.parse_fast_line(LINE)
            hub.publish(r)
            self.assertFalse(list(Path(tmp).iterdir()))
            for state in [0, 1, 2, 5, 5]:
                hub.publish(dict(r, simulated=False, flight_state=state))
            hub.writer.drain()
            self.assertIsNone(hub.archive.file)
            path, = Path(tmp).glob('*.csv')
            rows = [d.parse_log_line(line) for line in path.read_text().splitlines()[1:]]
            self.assertEqual([r['flight_state'] for r in rows], [0, 1, 2, 5])
            self.assertEqual(rows[0]['sequence'], 65535)
            self.assertEqual(rows[0]['uptime_s'], 12.345)
            hub.archive = d.Archive(path)
            hub.publish(dict(r, simulated=False))
            hub.writer.drain()
            self.assertTrue(hub.archive.error)
            hub.close()

    def test_journal_and_baseline(self):
        import sqlite3
        import mission
        with tempfile.TemporaryDirectory() as folder:
            hub=d.Hub()
            hub.archive=d.Archive(Path(folder))
            feed=d.GroundFeed()
            from test_pad_radio import FULL
            feed.receive(hub,"$V,gs-2,fc-2,LIVE,abcdef123456,123456abcdef")
            feed.receive(hub,FULL)
            for n,state in enumerate([0,1,2,3,4,5]):
                feed.receive(hub,f"$F2,{1000+n*20},{state},1,3,0,0,0,0,-70,10,17,{n}")
            hub.close()
            dbfile,=Path(folder).glob("*.sqlite3")
            rows=list(mission.replay(dbfile))
            self.assertEqual([r["flight_state"] for r in rows],[0,0,1,2,3,4,5])
            self.assertEqual(rows[-1]["flight_build"],"123456abcdef")
            db=sqlite3.connect(dbfile)
            self.assertEqual(db.execute("SELECT value FROM metadata WHERE key='outcome'").fetchone()[0],"landed")
            self.assertIn("$F2",db.execute("SELECT source_lines FROM samples WHERE id=3").fetchone()[0])
            db.close()

    def test_storage_stall(self):
        import threading
        gate=threading.Event()
        hub=d.Hub()
        try:
            hub._submit(gate.wait,3)
            q=hub.subscribe()
            hub.publish(d.parse_fast_line(LINE))
            self.assertTrue(any(q.get(timeout=.5).get("sequence")==65535 for _ in range(2)))
        finally:
            gate.set()
            hub.close()

    def test_interrupted_archive(self):
        import mission
        with tempfile.TemporaryDirectory() as folder:
            hub=d.Hub()
            hub.archive=d.Archive(Path(folder))
            for t in (0,35000,36000):
                hub.publish(dict(d.parse_fast_line(LINE),t=t,flight_state=0 if t<36000 else 1,simulated=False))
            hub.close()
            dbfile,=Path(folder).glob("*.sqlite3")
            self.assertEqual([r["t"] for r in mission.replay(dbfile)],[35000,36000])

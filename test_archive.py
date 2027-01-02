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
            self.assertIsNone(hub.archive.file)
            path, = Path(tmp).glob('*.csv')
            rows = [d.parse_log_line(line) for line in path.read_text().splitlines()[1:]]
            self.assertEqual([r['flight_state'] for r in rows], [1, 2, 5])
            self.assertEqual(rows[0]['sequence'], 65535)
            self.assertEqual(rows[0]['uptime_s'], 12.345)
            hub.archive = d.Archive(path)
            hub.publish(dict(r, simulated=False))
            self.assertTrue(hub.archive.error)
            hub.close()

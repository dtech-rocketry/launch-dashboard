"""Bounded, single-writer mission journal. All filesystem IO runs off the receiver."""
from contextlib import closing
import collections
import json
import queue
import sqlite3
import threading
import time
from pathlib import Path


class Writer:
    def __init__(self):
        self.queue = queue.Queue(4096)
        self.error = None
        self.dropped = 0
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def submit(self, fn, *args):
        try:
            self.queue.put_nowait((fn, args))
        except queue.Full:
            self.dropped += 1

    def _run(self):
        while True:
            item = self.queue.get()
            try:
                if item is None:
                    return
                fn, args = item
                fn(*args)
            except Exception as exc:
                self.error = str(exc)
            finally:
                self.queue.task_done()

    def drain(self):
        self.queue.join()

    def close(self):
        self.queue.put(None)
        self.thread.join()


class Journal:
    def __init__(self, folder, header, encode):
        self.folder = Path(folder)
        self.header, self.encode = header, encode
        self.file = self.db = self.error = self.previous = self.last = None
        self.buffer = collections.deque(maxlen=3000)
        self.pending = collections.deque(maxlen=100)
        self.count = 0

    def event(self, text):
        stamp = time.time_ns() // 1000000
        if self.db:
            self.db.execute("INSERT INTO events VALUES(?,?,?)", (self.count, stamp, text))
        else:
            self.pending.append((stamp, text))

    def start(self):
        self.folder.mkdir(parents=True, exist_ok=True)
        name = time.strftime("%Y%m%d-%H%M%S", time.gmtime()) + f"Z-{time.time_ns()}"
        self.file = (self.folder / (name + ".csv")).open("x", encoding="utf8", newline="")
        self.file.write(self.header.rstrip() + ",sequence,simulated,sensor_age_ms,received_ms,station_version,flight_version,station_build,flight_build\n")
        self.db = sqlite3.connect(self.folder / (name + ".sqlite3"))
        self.db.executescript("""
            PRAGMA user_version=1;
            CREATE TABLE samples(id INTEGER PRIMARY KEY, received_ms INTEGER, uptime REAL,
                sequence INTEGER, state INTEGER, decoded TEXT, source_lines TEXT);
            CREATE INDEX sample_time ON samples(uptime);
            CREATE TABLE events(sample_id INTEGER, received_ms INTEGER, detail TEXT);
            CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO metadata VALUES ('outcome','interrupted');
        """)
        self.count = 0
        self.last = None
        self.updated = time.monotonic()
        self.db.executemany("INSERT INTO events VALUES(0,?,?)", self.pending)
        self.pending.clear()

    def close(self, reason="interrupted"):
        db, file = self.db, self.file
        self.db = self.file = None
        try:
            if db:
                try:
                    db.execute("UPDATE metadata SET value=? WHERE key='outcome'", (reason,))
                    db.commit()
                finally:
                    db.close()
        finally:
            if file:
                file.close()

    def append(self, rec, lines=()):
        if self.error:
            return
        try:
            state, uptime = rec.get("flight_state"), rec.get("uptime_s")
            reset = uptime is not None and self.previous is not None and uptime < self.previous - 1.5
            self.previous = uptime
            if reset or rec.get("simulated"):
                self.close("reset" if reset else "source changed")
                self.buffer.clear()
                self.pending.clear()
                if rec.get("simulated"):
                    return
            if state == 0:
                self.close("returned to idle")
            while self.buffer and rec["t"] - self.buffer[0][0]["t"] > 30000:
                self.buffer.popleft()
            if state == 0:
                self.buffer.append((rec, lines))
                return
            if state not in (1,2,3,4,5):
                return
            if not self.file:
                if state == 5:
                    return
                self.start()
                while self.buffer:
                    self.write(*self.buffer.popleft())
            self.write(rec, lines)
            if state == 5:
                self.close("landed")
        except (OSError, sqlite3.Error, ValueError) as exc:
            self.error = str(exc)
            self.close("write failure")

    def write(self, rec, lines):
        self.count += 1
        uptime = rec.get("uptime_s")
        state = rec["flight_state"]
        self.db.execute("INSERT INTO samples VALUES(?,?,?,?,?,?,?)",
            (self.count,rec["t"],uptime,rec.get("sequence"),state,
             json.dumps(rec,separators=(',',':'),allow_nan=False),json.dumps(lines)))
        for k in ("station_version","flight_version","station_build","flight_build","dashboard_build"):
            if rec.get(k) and (not self.last or rec[k] != self.last.get(k)):
                self.db.execute("INSERT OR REPLACE INTO metadata VALUES(?,?)",(k,rec[k]))
        if self.last is None or state != self.last["flight_state"]:
            self.db.execute("INSERT INTO events VALUES(?,?,?)",(self.count,rec["t"],f"state {state}"))
        if self.last and rec["t"] - self.last["t"] > 500:
            self.db.execute("INSERT INTO events VALUES(?,?,?)",(self.count,rec["t"],"receive gap"))
        self.last = rec
        row = self.encode(rec).rstrip().split(",")
        if uptime is not None:
            row[0] = f"{uptime:.3f}"
        extra = [rec.get("sequence"),0 if "simulated" in rec else None,rec.get("sensor_age_ms"),rec["t"]]
        extra.extend(rec.get(k) for k in ("station_version","flight_version","station_build","flight_build"))
        self.file.write(",".join(row + ["" if x is None else str(x) for x in extra]) + "\n")
        if self.count == 1 or time.monotonic()-self.updated >= .5:
            self.file.flush()
            self.db.commit()
            self.updated = time.monotonic()


def replay(path):
    with closing(sqlite3.connect(Path(path).resolve().as_uri()+"?mode=ro", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        for (record,) in db.execute("SELECT decoded FROM samples ORDER BY id"):
            yield json.loads(record)

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { build } from 'rolldown';
import test from 'node:test';
const bundle = await build({ input: 'src/lib/session.ts', write: false });
const { Session, link, csv, parseCsv, lookup, continuity, fix, offset } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.output[0].code).toString('base64')
);
test('freshness requires connected transport and a recent packet', () => {
  assert.equal(link('disconnected', 1, 10), 'disconnected');
  assert.equal(link('connected', null, 10), 'waiting');
  assert.equal(link('connected', 1, 3001), 'stale');
  assert.equal(link('connected', 3000, 3001), 'receiving');
});
test('replay preserves gaps, unknowns, zero and flags', () => {
  const s = parseCsv('uptime_s,flight_state,alt_m,battery_mv,imu_ok\n0,1,0,,0\n1,2,5,4100,1');
  const r = parseCsv(csv(s.rows)).rows;
  assert.equal(r[0].alt_m, 0);
  assert.equal(r[0].battery_mv, null);
  assert.equal(r[0].imu_ok, false);
  assert.equal(r[1].gap, true);
  assert.equal(r[1].velocity, null);
  assert.throws(() => parseCsv('uptime_s,flight_state,alt_m\n0,9,2'));
});
test('one hour at 50 Hz, then rollover', () => {
  const s = new Session();
  for (let i = 0; i < 180000; i++) s.append({ uptime_s: i / 50, flight_state: 2, alt_m: i / 50 }, i * 20);
  assert.equal(s.rows.length, 180000);
  assert.equal(s.dropped, 0);
  assert.equal(lookup(s.rows, 900), 45000);
  assert.ok(Math.abs(s.rows.at(-1).velocity - 1) < 0.001);
  for (let i = 180000; i < 201000; i++) s.append({ uptime_s: i / 50, flight_state: 3 }, i * 20);
  assert.equal(s.dropped, 10000);
  assert.equal(s.rows.length, 191000);
});

test('Python recording v1 imports and exports the same columns', () => {
  const data = readFileSync('../contracts/recording-v1.csv', 'utf8');
  const session = parseCsv(data);
  assert.equal(session.rows.length, 2);
  assert.equal(session.rows[1].flight_state, 2);
  assert.equal(csv(session.rows).split('\n')[0], data.split(/\r?\n/)[0]);
});

test('loss estimates require stable timestamps and distinguish missing samples', () => {
  const s = new Session();
  for (let i = 0; i < 25; i++) if (i !== 9) s.append({ flight_state: 2, uptime_s: i / 50 }, i * 20);
  assert.equal(continuity(s.rows, 5).percent, null);
  assert.equal(continuity(s.rows, 23).missing, 1);
  assert.equal(continuity(s.rows, 23).percent, 100 / 24);
});
test('invalid coordinates and missing fixes cannot become landing positions', () => {
  assert.equal(fix({ gps_fix: 0, lat: 1, lon: 2 }), null);
  assert.equal(fix({ gps_fix: 1, lat: 91, lon: 2 }), null);
  const point = offset({ lat: 0, lon: 179.999 }, { lat: 0, lon: -179.999 });
  assert.ok(point.distance > 220 && point.distance < 225);
  assert.equal(point.bearing, 90);
});
test('one report per landing, preserving last known position without inventing touchdown fix', () => {
  const s = parseCsv(
    'uptime_s,flight_state,alt_m,gps_fix,lat,lon\n0,1,0,1,0,0\n1,2,2,1,1,1\n2,4,45,1,3,2\n3,5,0,0,,\n4,5,0,0,,\n5,0,0,0,,\n6,2,1,0,,\n7,5,0,0,,',
  );
  assert.equal(s.reports.length, 2);
  assert.equal(s.reports[0].fix.landed, false);
  assert.equal(s.reports[0].fix.lat, 3);
  assert.equal(s.reports[0].high, 45);
  assert.equal(s.reports[1].fix, null);
  assert.equal(s.reports[1].high, 1);
});

test('pad pressure zero cannot become a velocity peak', () => {
  const s = parseCsv('uptime_s,flight_state,alt_m\n0,0,6\n0.1,0,0\n0.2,1,0\n0.3,2,0.1');
  assert.equal(s.rows[1].velocity, null);
  assert.equal(s.rows[2].high, 0);
  assert.ok(Math.abs(s.rows[3].speed - 1) < 1e-6);
});

test('encoder scale supports either direction and refuses extrapolation', async () => {
  const built = await build({ input: 'src/lib/brakes.ts', write: false });
  const { brakeAngle } = await import(
    'data:text/javascript;base64,' + Buffer.from(built.output[0].code).toString('base64')
  );
  const scale = { closed: 100, open: -20, degrees: 60 };
  assert.equal(brakeAngle(40, scale), 30);
  assert.equal(brakeAngle(70, { ...scale, points: [[40, 20]] }), 10);
  assert.equal(brakeAngle(10, { ...scale, points: [[40, 20]] }), 40);
  assert.equal(
    brakeAngle(10, {
      ...scale,
      points: [
        [40, 20],
        [50, 30],
      ],
    }),
    null,
  );
  assert.equal(brakeAngle(101, scale), null);
  assert.equal(brakeAngle(40, null), null);
  assert.equal(brakeAngle(null, scale), null);
  assert.equal(brakeAngle(0, { closed: 0, open: 200, degrees: 50 }), 0);
});

test('sequence rollover, duplicate, restart and simulation export', () => {
  const s = parseCsv(
    'uptime_s,flight_state,alt_m,sequence,simulated\n1,2,1,65535,1\n1.02,2,2,1,1\n1.03,2,2,1,1\n1.04,2,3,2,1',
  );
  const rows = parseCsv(csv(s.rows)).rows;
  assert.equal(rows[0].simulated, true);
  assert.equal(continuity(rows, 3).missing, 1);
  rows[3].uptime_s = 0;
  rows[3].sequence = 50;
  assert.equal(continuity(rows, 3).missing, 1);
});

test('late packets reconcile holes, duplicates never count as loss', () => {
  const s = parseCsv(
    'uptime_s,flight_state,alt_m,sequence\n' +
      [100, 102, 101, 103, 103].map((n) => n / 50 + ',2,0,' + n).join('\n'),
  );
  const stats = continuity(s.rows, 4);
  assert.equal(stats.missing, 0);
  assert.equal(stats.late, 1);
  assert.equal(stats.duplicates, 1);
});
test('GPS carries its own age and cached rows are not new fixes', () => {
  const s = parseCsv(
    'uptime_s,flight_state,alt_m,gps_fix,lat,lon,sensor_age_ms\n0,0,1,1,37,-122,0\n2.9,0,1,1,37,-122,2900',
  );
  assert.equal(s.fixes.length, 1);
  assert.equal(fix(s.rows[1]).time, 0);
});

test('long archive replay retains the entire timeline', () => {
  const trace =
    'uptime_s,flight_state,alt_m,sequence\n' +
    Array.from({ length: 200001 }, (_, i) => i / 50 + ',1,0,' + (i % 65536)).join('\n');
  const session = parseCsv(trace);
  assert.equal(session.rows.length, 200001);
  assert.equal(session.dropped, 0);
  assert.equal(session.rows.at(-1).time, 4000);
});

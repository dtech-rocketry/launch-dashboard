import { fix, makeReport, type Report } from './flight';
export { continuity, offset, fix } from './flight';
import SequenceTracker from './continuity.js';
import { STATE_NAMES, normalizeTelemetry, STALE_MS, type TelemetryRecord } from './telemetry';
export type Frame = TelemetryRecord & {
  time: number;
  velocity: number | null;
  gap: boolean;
  burn: number | null;
  high: number | null;
  speed: number | null;
  load: number | null;
};
export const fields =
  'uptime_s,flight_state,battery_mv,vbus_mv,battery_percent,alt_m,peak_m,accel_g,baro_m,temp_c,press_hpa,gps_fix,gps_sats,gps_view,lat,lon,gps_alt_m,vsys_mv,imu_ok,bme_ok,pmu_ok,lora_ok,enc_count,motor_on,roll_deg,pitch_deg,yaw_deg,rssi_dbm,snr_db'.split(
    ',',
  ) as (keyof TelemetryRecord)[];
export function link(status: string, last: number | null, now: number) {
  if (status !== 'connected') return status;
  if (last == null) return 'waiting';
  return now - last >= STALE_MS ? 'stale' : 'receiving';
}
function peak(a?: number | null, b?: number | null) {
  return a == null ? (b ?? null) : b == null ? a : Math.max(a, b);
}
export class Session {
  private tracker = new SequenceTracker();
  timeline: { at: number; text: string; seconds: number }[] = [];
  mark(i: number, text: string) {
    const row = this.rows[i];
    if (!row) return;
    this.timeline.push({ at: i + this.dropped, text, seconds: row.time });
    if (this.timeline.length > 25000) this.timeline.splice(0, 1000);
  }
  rows: Frame[] = [];
  reports: Report[] = [];
  fixes: number[] = [];
  starts: number[] = [0];
  private trimmed = false;
  private reported = false;
  private rejectedAtStart = 0;
  private overrunsAtStart = 0;
  events: number[] = [];
  dropped = 0;
  invalid = 0;
  overruns = 0;
  noteOverrun() {
    this.overruns++;
    this.last = null;
  }
  noteInvalid() {
    this.invalid++;
  }
  setStatus(source: string, status: string, detail: string) {
    if (source !== this.source && this.rows.length) Object.assign(this, new Session());
    if (this.rows.length && status !== this.status) this.mark(this.rows.length - 1, 'Transport / ' + status);
    this.source = source;
    this.status = status;
    this.detail = detail;
    if (status !== 'connected') this.last = null;
  }
  last: number | null = null;
  status = 'connecting';
  source = 'gs';
  detail = '';
  append(rec: TelemetryRecord, now: number) {
    const prev = this.rows.at(-1);
    const dtWall = this.last == null ? 0 : (now - this.last) / 1000;
    const raw = rec.uptime_s;
    const reset = prev && raw != null && prev.uptime_s != null && raw < prev.uptime_s - 1.5;
    const delta = raw != null && prev?.uptime_s != null && !reset ? raw - prev.uptime_s : dtWall;
    const time = prev ? prev.time + Math.max(0, delta) : 0;
    const gap = !!prev && (reset || delta > 0.5 || delta < 0 || this.last == null || dtWall > 0.5);
    const fresh = reset || !prev || (rec.flight_state === 0 && prev.flight_state === 5);
    if (fresh && prev) {
      this.starts.push(this.rows.length);
      this.reported = false;
      this.trimmed = false;
      this.rejectedAtStart = this.invalid;
      this.overrunsAtStart = this.overruns;
    }
    // A pressure zero is a coordinate change, not vertical travel. Start the
    // flight statistics at departure from IDLE, including in archived replays.
    const onPad = rec.flight_state === 0;
    const base = fresh || onPad || prev?.flight_state === 0 ? undefined : prev;
    let velocity = null;
    if (base && !gap && delta > 0.008 && rec.alt_m != null && base.alt_m != null) {
      const v = (rec.alt_m - base.alt_m) / delta;
      velocity = base.velocity == null ? v : base.velocity * 0.55 + v * 0.45;
    }
    const burn = rec.flight_state === 0 ? null : (base?.burn ?? (rec.flight_state === 2 ? time : null));
    if (!prev || prev.flight_state !== rec.flight_state || gap) this.events.push(this.rows.length);
    this.rows.push({
      ...rec,
      time,
      velocity,
      gap,
      burn,
      high: peak(base?.high, peak(rec.alt_m, rec.peak_m)),
      speed: peak(base?.speed, velocity == null ? null : Math.abs(velocity)),
      load: peak(base?.load, rec.accel_g == null ? null : Math.abs(rec.accel_g)),
    });
    const id = this.rows.length - 1;
    if (!prev || rec.flight_state !== prev.flight_state)
      this.mark(id, 'Phase / ' + (STATE_NAMES[rec.flight_state ?? -1] ?? 'Unknown'));
    if (gap) this.mark(id, reset ? 'Clock reset' : 'Telemetry interruption');
    if (reset) this.tracker = new SequenceTracker();
    const missed = { skipped: 0 };
    const verdict = this.tracker.push(rec.sequence, rec.uptime_s, missed);
    if (verdict !== 'received' && verdict !== 'unknown' && verdict !== 'start')
      this.mark(id, 'Link / ' + verdict + (missed.skipped ? ' / ' + missed.skipped : ''));
    for (const key of ['imu_ok', 'bme_ok', 'pmu_ok', 'lora_ok', 'gps_fix', 'simulated'] as const)
      if (prev && prev[key] !== rec[key]) this.mark(id, key + ' / ' + (rec[key] ?? 'unknown'));
    if (prev && (prev.sensor_age_ms ?? 0) > 1000 !== (rec.sensor_age_ms ?? 0) > 1000)
      this.mark(id, (rec.sensor_age_ms ?? 0) > 1000 ? 'Slow sensors stale' : 'Sensor cache changed');
    const nextFix = fix(this.rows.at(-1)),
      lastFix = fix(this.rows[this.fixes.at(-1) ?? -1]);
    if (
      nextFix &&
      (!lastFix ||
        fresh ||
        rec.sensor_age_ms == null ||
        rec.sensor_age_ms === 0 ||
        rec.sensor_age_ms < (prev?.sensor_age_ms ?? 0) ||
        (nextFix.time - lastFix.time > 0.25 && (nextFix.lat !== lastFix.lat || nextFix.lon !== lastFix.lon)))
    )
      this.fixes.push(this.rows.length - 1);
    if (rec.flight_state === 5 && !this.reported) {
      this.reported = true;
      this.reports.push(
        makeReport(
          this.rows,
          this.starts.at(-1) ?? 0,
          this.source,
          this.invalid - this.rejectedAtStart,
          this.overruns - this.overrunsAtStart,
          this.trimmed,
        ),
      );
      if (this.reports.length > 30) this.reports.shift();
    }
    this.last = now;
    if (this.source !== 'replay' && this.rows.length > 200000) {
      this.rows.splice(0, 10000);
      this.dropped += 10000;
      this.fixes = this.fixes.filter((i) => i >= 10000).map((i) => i - 10000);
      if ((this.starts.at(-1) ?? 0) < 10000) this.trimmed = true;
      this.starts = [0, ...this.starts.filter((i) => i > 10000).map((i) => i - 10000)];
      this.events = this.events.filter((i) => i >= 10000).map((i) => i - 10000);
    }
  }
}
export function lookup(rows: Frame[], time: number) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const i = (lo + hi) >>> 1;
    if (rows[i].time <= time) lo = i + 1;
    else hi = i;
  }
  return Math.max(0, lo - 1);
}
export function parseCsv(text: string) {
  const [header, ...lines] = text.trim().split(/\r?\n/);
  const keys = header.trim().split(',');
  if (!['uptime_s', 'flight_state', 'alt_m'].every((k) => keys.includes(k)))
    throw Error('Expected a D.ARC CSV with uptime, state and altitude.');
  const session = new Session();
  session.setStatus('replay', 'finished', '');
  for (const line of lines) {
    if (!line.trim()) continue;
    const cells = line.split(',');
    const data: Record<string, number | boolean | string | null> = {};
    keys.forEach((key, i) => {
      const v = cells[i]?.trim();
      if (!v) data[key] = null;
      else if (key.endsWith('_version') || key.endsWith('_build'))
        data[key] = /^[a-z0-9-]{1,32}$/i.test(v) ? v : null;
      else if (key.endsWith('_ok') || key === 'motor_on' || key === 'simulated')
        data[key] = v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : null;
      else data[key] = Number(v);
    });
    const r = normalizeTelemetry(data);
    if (r.uptime_s == null || cells.length !== keys.length || r.flight_state == null)
      throw Error('Invalid time, state or column count at row ' + (session.rows.length + 2));
    session.append(r, r.received_ms ?? r.uptime_s * 1000);
  }
  if (!session.rows.length) throw Error('The recording is empty.');
  return session;
}
export function csv(rows: Frame[]) {
  const columns: (keyof Frame)[] = rows.some((r) => r.sequence != null || r.simulated != null)
    ? [...fields, 'sequence', 'simulated']
    : [...fields];
  const extra = [
    'sensor_age_ms',
    'received_ms',
    'station_version',
    'flight_version',
    'station_build',
    'flight_build',
    'dashboard_build',
  ] as const;
  if (rows.some((r) => r.sensor_age_ms != null || r.station_version != null)) columns.push(...extra);
  return [
    columns.join(','),
    ...rows.map((r) =>
      columns
        .map((k) => {
          const v = r[k];
          return typeof v === 'boolean' ? Number(v) : k === 'uptime_s' ? (v ?? r.time) : v;
        })
        .join(','),
    ),
  ].join('\n');
}

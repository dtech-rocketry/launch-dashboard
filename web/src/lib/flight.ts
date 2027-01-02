import SequenceTracker from './continuity.js';
import type { Frame } from './session';
import { STATE_NAMES } from './telemetry';

export type Fix = { lat: number; lon: number; time: number; gap: boolean; landed: boolean };
export function fix(r?: Frame): Fix | null {
  if (
    !r ||
    !r.gps_fix ||
    r.gps_fix < 1 ||
    r.lat == null ||
    r.lon == null ||
    !Number.isFinite(r.lat) ||
    !Number.isFinite(r.lon) ||
    Math.abs(r.lat) > 90 ||
    Math.abs(r.lon) > 180
  )
    return null;
  return {
    lat: r.lat,
    lon: r.lon,
    time: r.time - (r.sensor_age_ms ?? 0) / 1000,
    gap: r.gap,
    landed: r.flight_state === 5,
  };
}
export function offset(origin: Fix, point: Fix) {
  const rad = Math.PI / 180;
  const east =
    6371000 *
    rad *
    (((point.lon - origin.lon + 540) % 360) - 180) *
    Math.cos((rad * (point.lat + origin.lat)) / 2);
  const north = 6371000 * rad * (point.lat - origin.lat);
  return {
    east,
    north,
    distance: Math.hypot(east, north),
    bearing: (Math.atan2(east, north) / rad + 360) % 360,
  };
}
export function continuity(rows: Frame[], index: number) {
  const tracker = new SequenceTracker();
  const first = rows[Math.max(0, index - 120)];
  if (first) tracker.push(first.sequence, first.uptime_s, { skipped: 0 });
  const intervals = [];
  for (let i = Math.max(1, index - 119); i <= index; i++) {
    const r = rows[i],
      p = rows[i - 1];
    const dt = r.uptime_s != null && p.uptime_s != null ? r.uptime_s - p.uptime_s : null;
    const bin = { dt, gap: r.gap, time: r.time, skipped: 0 };
    tracker.push(r.sequence, r.uptime_s, bin);
    intervals.push(bin);
  }
  const sorted = intervals
    .map((x) => x.dt)
    .filter((x): x is number => x != null && x > 0 && x <= 0.5)
    .sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const period =
    sorted.length >= 8 &&
    sorted.filter((v) => Math.abs(v - median) <= 0.26 * median).length >= sorted.length * 0.6
      ? median
      : null;
  let missing = 0,
    observed = 0;
  const measured = rows[index]?.sequence != null;
  const bins = intervals.map((bin) => {
    if (measured) return bin;
    const { dt, time, gap } = bin;
    const valid = dt != null && dt > 0;
    const skipped = valid && period ? Math.max(0, Math.round(dt / period) - 1) : 0;
    if (valid) observed++;
    missing += skipped;
    return { dt, time, gap, skipped };
  });
  if (measured) {
    missing = tracker.missing;
    observed = tracker.received;
  }
  return {
    late: tracker.late,
    duplicates: tracker.duplicates,
    pending: tracker.pending.size,
    confirmed: tracker.confirmed,
    resets: tracker.resets,
    measured,
    bins,
    period,
    missing,
    percent: (measured ? observed : period) ? (100 * missing) / (observed + missing) : null,
  };
}

export type Report = {
  profile: string;
  source: string;
  start: number;
  end: number;
  duration: number | null;
  frames: number;
  high: number | null;
  speed: number | null;
  load: number | null;
  gaps: number;
  invalid: number;
  overruns: number;
  fix: Fix | null;
  phases: { name: string; time: number }[];
  partial: boolean;
};
export function makeReport(
  rows: Frame[],
  start: number,
  source: string,
  invalid: number,
  overruns: number,
  partial: boolean,
): Report {
  const end = rows.at(-1)!;
  const phases: Report['phases'] = [];
  let yMin = 0;
  let gaps = 0,
    last: Fix | null = null;
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    if (r.gap) gaps++;
    yMin = Math.min(yMin, r.alt_m ?? 0);
    last = fix(r) ?? last;
    if (i === start || r.flight_state !== rows[i - 1].flight_state)
      phases.push({ name: STATE_NAMES[r.flight_state!] ?? 'Unknown', time: r.time });
  }
  const sampleStep = Math.max(1, Math.ceil((rows.length - start) / 550));

  const profile: string[] = [];
  let pen = false;
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    if (r.gap || r.alt_m == null) pen = false;
    if (r.alt_m == null || ((i - start) % sampleStep && i !== rows.length - 1 && pen)) continue;
    const x = (600 * (r.time - rows[start].time)) / Math.max(0.001, end.time - rows[start].time);
    const y = 118 - (114 * (r.alt_m - yMin)) / Math.max(1, (end.high ?? 0) - yMin);
    profile.push((pen ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1));
    pen = true;
  }
  return {
    profile: profile.join(' '),
    source,
    start: rows[start].time,
    end: end.time,
    duration: end.burn == null ? null : end.time - end.burn,
    frames: rows.length - start,
    high: end.high,
    speed: end.speed,
    load: end.load,
    gaps,
    invalid,
    overruns,
    fix: last,
    phases,
    partial: partial || end.burn == null || rows[start].flight_state! >= 2,
  };
}

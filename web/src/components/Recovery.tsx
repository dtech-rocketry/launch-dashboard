import { useState } from 'react';
import { clock } from '../lib/clock';
import { continuity, fix, offset, type Fix, type Report } from '../lib/flight';
import type { Session } from '../lib/session';

export interface ViewProps {
  session: Session;
  index: number;
}
function floorIndex(ids: number[], limit: number) {
  let lo = 0,
    hi = ids.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ids[mid] <= limit) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
function coords(f: Fix) {
  return f.lat.toFixed(6) + ', ' + f.lon.toFixed(6);
}
export function LandingMap({ session, index, status }: ViewProps & { status: string }) {
  const { rows, fixes, starts } = session;
  const [zoom, setZoom] = useState(1);
  const [layer, setLayer] = useState<{ url: string; bounds: number[] } | null>(null);
  const first = 1 + floorIndex(fixes, (starts[floorIndex(starts, index)] ?? 0) - 1);
  const last = floorIndex(fixes, index);
  const origin = first <= last ? fix(rows[fixes[first]]) : null;
  const current = origin && fix(rows[fixes[last]]);
  if (!origin || !current) return <div className="blank">Awaiting a valid GPS fix</div>;
  const points = [];
  let max = 5;
  const step = Math.max(1, Math.ceil((last - first) / 1000));
  for (let i = first; i <= last; i = Math.min(i + step, last)) {
    const f = fix(rows[fixes[i]])!;
    const p = offset(origin, f);
    max = Math.max(max, Math.abs(p.east), Math.abs(p.north));
    points.push({ ...p, gap: f.gap || (i > first && fixes[i] - fixes[i - 1] > 1) });
    if (i === last) break;
  }
  const end = points.at(-1)!;
  const meters = 10 ** Math.floor(Math.log10(max / 2));
  const grid = Math.ceil(max / 2 / meters) * meters;
  const scale = (80 / grid) * zoom;
  const x = (v: number) => 200 + (v - (zoom > 1 ? end.east : 0)) * scale;
  const y = (v: number) => 200 - (v - (zoom > 1 ? end.north : 0)) * scale;
  const corner = (lat: number, lon: number) => offset(origin, { ...origin, lat, lon });
  const nw = layer && corner(layer.bounds[3], layer.bounds[0]);
  const se = layer && corner(layer.bounds[1], layer.bounds[2]);
  const age = Math.max(rows[index].time - current.time, (rows[index].sensor_age_ms ?? 0) / 1000);
  const held = status !== 'receiving' && status !== 'Review';
  return (
    <div className="recovery">
      <div className="geo">
        <small>
          {held || age > 0.01 ? 'Last valid fix' : current.landed ? 'Landed fix' : 'GPS fix'} ·{' '}
          {held ? status : status === 'Review' ? clock(current.time) : age.toFixed(1) + ' s ago'}
        </small>
        <b>{coords(current)}</b>
      </div>
      <svg className="map" viewBox="0 0 400 400" role="img" aria-label="Local GPS track, north up">
        <defs>
          <pattern id="local-grid" patternUnits="userSpaceOnUse" width="40" height="40" x={x(0)} y={y(0)}>
            <path d="M40 0H0V40" fill="none" stroke="currentColor" opacity=".25" />
          </pattern>
        </defs>
        {layer && nw && se && (
          <image
            href={layer.url}
            x={x(nw.east)}
            y={y(nw.north)}
            width={(se.east - nw.east) * scale}
            height={(nw.north - se.north) * scale}
            preserveAspectRatio="none"
            style={{ filter: 'grayscale(1)' }}
            opacity=".48"
          />
        )}
        <rect width="400" height="400" fill="url(#local-grid)" />
        <g stroke="currentColor" fill="none">
          {[40, 80, 120, 160].map((radius) => (
            <circle key={radius} cx={x(0)} cy={y(0)} r={radius} opacity=".22" strokeDasharray="3 4" />
          ))}
          <path
            d={points.map((p, i) => (!i || p.gap ? 'M' : 'L') + x(p.east) + ' ' + y(p.north)).join(' ')}
            strokeWidth="2"
          />
          <rect x={x(0) - 5} y={y(0) - 5} width="10" height="10" strokeWidth="2" />
          <circle cx={x(end.east)} cy={y(end.north)} r="10" />
          <path d="M16 369v6h80v-6M371 48V20l-6 11m6-11 6 11" />
        </g>
        <g fill="currentColor" fontSize="14">
          <circle cx={x(end.east)} cy={y(end.north)} r="4" />
          <text x="365" y="15">
            N
          </text>
          <text x="15" y="363">
            {grid / zoom} m
          </text>
        </g>
      </svg>
      <div className="mapbar">
        <span>□ First fix · ● Latest</span>
        {layer ? (
          <button onClick={() => setLayer(null)}>Remove imagery</button>
        ) : (
          <label style={{ cursor: 'pointer' }}>
            Offline imagery
            <input
              hidden
              type="file"
              accept="image/jpeg,image/png"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                const raw = prompt('North-up local image bounds in decimal degrees (west,south,east,north)');
                if (!raw) return;
                const fields = raw.split(','),
                  bounds = fields.map(Number),
                  [w, s, east, n] = bounds;
                if (
                  !['image/jpeg', 'image/png'].includes(f.type) ||
                  f.size > 20000000 ||
                  fields.some((v) => !v.trim()) ||
                  bounds.length !== 4 ||
                  !bounds.every(Number.isFinite) ||
                  w >= east ||
                  s >= n ||
                  w < -180 ||
                  east > 180 ||
                  s < -90 ||
                  n > 90 ||
                  east - w > 1 ||
                  n - s > 1
                ) {
                  alert('Select a PNG or JPEG up to 20 MB with valid local bounds up to one degree.');
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => setLayer({ url: String(reader.result), bounds });
                reader.readAsDataURL(f);
              }}
            />
          </label>
        )}
        <button onClick={() => setZoom(zoom === 1 ? 4 : 1)}>{zoom === 1 ? 'Follow 4×' : 'Fit track'}</button>
      </div>
      <div className="mapbar">
        <b>
          {end.distance.toFixed(1)} m · {end.distance < 0.1 ? '—' : end.bearing.toFixed(0) + '° true'}
        </b>
        <a
          href={
            'https://www.openstreetmap.org/?mlat=' +
            current.lat +
            '&mlon=' +
            current.lon +
            '#map=17/' +
            current.lat +
            '/' +
            current.lon
          }
          target="_blank"
          rel="noreferrer"
        >
          Open street map ↗
        </a>
      </div>
    </div>
  );
}

export function LinkView({ session, index }: ViewProps) {
  const { measured, bins, period, missing, percent, late, duplicates, pending, confirmed, resets } =
    continuity(session.rows, index);
  const max = Math.max(0.1, ...bins.map((b) => b.dt ?? 0));
  const alerts = bins.filter((b) => b.gap || b.skipped);
  return (
    <div className="analysis">
      {measured && (
        <p>
          {confirmed} confirmed / {pending} pending / {late} late / {duplicates} duplicate / {resets} resets
        </p>
      )}
      <small>{measured ? 'Sequence gaps' : 'Estimated missing frames'}</small>
      <strong>{percent == null ? '—' : percent.toFixed(1) + '%'}</strong>
      <p>
        {measured
          ? missing + ' missing end to end'
          : period
            ? missing + ' estimated missing · ' + (1000 * period).toFixed(1) + ' ms typical interval'
            : 'Waiting for consistent onboard timestamps'}
      </p>
      <svg
        viewBox="0 0 360 110"
        className="timing"
        preserveAspectRatio="none"
        aria-label="Intervals between frames, newest on right"
      >
        {bins.map((b, i) => (
          <rect
            key={i}
            x={(120 - bins.length + i) * 3}
            width="2"
            y={100 - (95 * Math.max(0, b.dt ?? 0)) / max}
            height={Math.max(1, (95 * (b.dt ?? 0)) / max)}
            fill="currentColor"
            opacity={b.gap || b.skipped ? 1 : 0.38}
          />
        ))}
        {period && (
          <path
            d={'M0 ' + (100 - (95 * period) / max) + 'h360'}
            stroke="currentColor"
            strokeDasharray="3 4"
          />
        )}
      </svg>
      <div className="row">
        <span>Last {bins.length} intervals</span>
        <b>{alerts.length} gaps / delays</b>
      </div>
      <div className="row">
        <span>Bridge overruns · session</span>
        <b>{session.overruns}</b>
      </div>
      <div className="row">
        <span>Invalid · session</span>
        <b>{session.invalid}</b>
      </div>
      {alerts
        .slice(-6)
        .reverse()
        .map((b, i) => (
          <div className="row" key={i}>
            <span>{clock(b.time)}</span>
            <b>
              {b.dt == null || b.dt < 0 ? 'Gap' : Math.round(b.dt * 1000) + ' ms'} ·{' '}
              {b.skipped ? (measured ? '' : '~') + b.skipped + ' missing' : 'break'}
            </b>
          </div>
        ))}
      <p>
        Bright bars mark delays or gaps.{' '}
        {measured
          ? 'Sequence gaps include receiver, bridge and browser drops. Radio loss alone cannot be isolated.'
          : 'Timing estimates include rate changes and interruptions. This feed lacks sequence numbers.'}
      </p>
    </div>
  );
}
function summary(r: Report) {
  const n = (v: number | null, units: string) => (v == null ? 'Unknown' : v.toFixed(2) + ' ' + units);
  return [
    ['Source', r.source === 'demo' ? 'Simulation' : r.source === 'replay' ? 'Replay' : 'Ground station'],
    ['Observed burn to landing', r.duration == null ? 'Unknown' : clock(r.duration)],
    ['Peak altitude', n(r.high, 'm')],
    ['Max |vertical speed|', n(r.speed, 'm/s')],
    ['Max |acceleration|', n(r.load, 'g')],
    ['Frames', String(r.frames)],
    ['Continuity breaks', String(r.gaps)],
    ['Invalid / overruns', r.invalid + ' / ' + r.overruns],
    [r.fix?.landed ? 'Landed fix' : 'Last valid fix', r.fix ? coords(r.fix) : 'Unavailable'],
    ...r.phases.map((p) => [p.name, clock(p.time)]),
  ];
}
function save(r: Report) {
  const doc = document.implementation.createHTMLDocument('Flight report');
  const style = doc.createElement('style');
  style.textContent =
    'body{font:15px system-ui;max-width:720px;margin:36px auto;padding:0 22px;color:#161616}h1{font-size:34px;letter-spacing:-1px;border-top:5px solid;padding-top:16px}table{width:100%;border-collapse:collapse}td{border-bottom:1px solid #bbb;padding:6px 0}td:last-child{text-align:right;font:14px monospace}small{display:block;margin-top:18px}svg{display:block;width:100%;margin:8px 0;border-bottom:1px solid} @media print{body{margin:0}tr{break-inside:avoid}}';
  doc.head.append(style);
  function add(tag: string, value: string) {
    const element = doc.createElement(tag);
    element.textContent = value;
    doc.body.append(element);
  }
  add('h1', 'Flight report / ' + (r.partial ? 'Partial capture' : 'Landed'));
  add('p', 'Session ' + clock(r.start) + ' to ' + clock(r.end));
  if (r.profile) {
    add('small', 'ALTITUDE / METERS   ?   ' + (r.high?.toFixed(1) ?? 'Unknown') + ' m peak');
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 600 120');
    const path = doc.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', r.profile);
    path.setAttribute('stroke', 'black');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-width', '1.6');
    svg.append(path);
    doc.body.append(svg);
  }
  const table = doc.createElement('table');
  for (const pair of summary(r)) {
    const tr = table.insertRow();
    for (const value of pair) tr.insertCell().textContent = value;
  }
  doc.body.append(table);
  add(
    'small',
    'Times refer to the session clock. Continuity breaks do not confirm radio losses. GPS coordinates are decimal degrees. The speed estimate uses altitude differences.',
  );
  const url = URL.createObjectURL(
    new Blob(['<!doctype html>', doc.documentElement.outerHTML], { type: 'text/html;charset=utf-8' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = 'flight-' + r.source + '-' + Date.now() + '.html';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
export function Reports({ session, index }: ViewProps) {
  const [selected, select] = useState(-1);
  const reports = session.reports.filter((r) => r.end <= (session.rows[index]?.time ?? -1));
  const report = reports[selected] ?? reports.at(-1);
  if (!report) return <div className="blank">A report appears at LANDED. In replay, seek to touchdown.</div>;
  return (
    <div className="analysis">
      <div className="mapbar">
        <select
          aria-label="Flight report"
          value={reports.indexOf(report)}
          onChange={(e) => select(+e.target.value)}
        >
          {reports.map((r, i) => (
            <option key={i} value={i}>
              Landing {clock(r.end)}
            </option>
          ))}
        </select>
        <button onClick={() => save(report)}>Download report</button>
      </div>
      <p>{report.partial ? 'Partial capture · ' : ''}Phase times use the session clock.</p>
      {report.profile && (
        <svg viewBox="0 0 600 120" className="reportPlot" aria-label="Altitude profile">
          <path d={report.profile} stroke="currentColor" strokeWidth="2" fill="none" />
        </svg>
      )}
      {summary(report).map(([key, value], i) => (
        <div className="row" key={i}>
          <span>{key}</span>
          <b>{value}</b>
        </div>
      ))}
      <p>Save before clearing, switching files or reloading. Reports stay in this session.</p>
    </div>
  );
}

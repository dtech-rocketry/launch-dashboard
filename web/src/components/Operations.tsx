import { useState } from 'react';
import { STATE_NAMES } from '../lib/telemetry';
import { continuity, fix, type Session } from '../lib/session';

async function local(path: string) {
  const response = await fetch('history' + path, { headers: { 'X-Darc-Local': '1' }, cache: 'no-store' });
  if (!response.ok) throw Error('Open the local bridge with archiving enabled.');
  return response;
}
export function History({ open }: { open: (file: File, compare: boolean) => void }) {
  const [names, list] = useState<string[]>([]);
  const [error, warn] = useState('');
  async function refresh() {
    try {
      warn('Loading…');
      const files = await (await local('')).json();
      list(files);
      warn(files.length ? '' : 'No closed flights yet.');
    } catch (e) {
      list([]);
      warn(String(e));
    }
  }
  async function load(name: string, compare: boolean) {
    try {
      const data = await (await local('/' + name)).blob();
      open(new File([data], name), compare);
    } catch (e) {
      warn(String(e));
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) void refresh();
      }}
    >
      <summary>Flight history</summary>
      <p>Local archives · UTC · newest first</p>
      {error}
      <div style={{ maxHeight: 240, overflowY: 'auto' }}>
        {names.map((n) => (
          <div className="row" key={n}>
            <span title={n}>
              {n.slice(0, 8)} / {n.slice(9, 15)}
            </span>
            <button onClick={() => void load(n, false)}>Replay</button>
            <button onClick={() => void load(n, true)}>Compare</button>
          </div>
        ))}
      </div>
    </details>
  );
}

export function Operations({
  session,
  index,
  status,
  view,
}: {
  session: Session;
  index: number;
  status: string;
  view: string;
}) {
  const [query, search] = useState('');
  const r = session.rows[index];
  if (!r) return <div className="blank">Waiting for telemetry</div>;
  const source =
    r.simulated || session.source === 'demo'
      ? 'Simulation'
      : session.source === 'replay' || status === 'Review'
        ? 'Replay'
        : status === 'receiving'
          ? 'Live'
          : 'Last known';
  if (view === 'Spectator')
    return (
      <div className="audience">
        <small>
          {source} / {status}
        </small>
        <b>{STATE_NAMES[r.flight_state ?? -1] ?? 'Unknown'}</b>
        <strong>{r.alt_m?.toFixed(1) ?? '—'} m</strong>
        <span>
          Peak {r.high?.toFixed(1) ?? '—'} m · Speed {r.velocity?.toFixed(1) ?? '—'} m/s
        </span>
      </div>
    );
  if (view === 'Inspector')
    return (
      <div className="analysis">
        <input
          aria-label="Filter telemetry"
          placeholder="Filter channels"
          value={query}
          onChange={(e) => search(e.target.value.toLowerCase())}
        />
        <p>
          {source} / Frame {index + session.dropped + 1}
        </p>
        {Object.entries(r)
          .filter(([k]) => k.includes(query))
          .map(([k, v]) => (
            <div className="row" key={k}>
              <span>{k}</span>
              <b>
                {v == null
                  ? '—'
                  : typeof v === 'number' && !Number.isInteger(v)
                    ? Number(v.toFixed(7))
                    : String(v)}
              </b>
            </div>
          ))}
      </div>
    );
  const link = continuity(session.rows, index);
  const checks: [string, boolean | null | undefined][] = [
    ['Live ground station', source === 'Live'],
    ['Idle', r.flight_state === 0],
    ['Motor stopped', r.motor_on == null ? null : !r.motor_on],
    ['IMU', r.imu_ok],
    ['Barometer', r.bme_ok],
    ['Power monitor', r.pmu_ok],
    ['Radio', r.lora_ok],
    ['GPS fix', r.gps_fix == null ? null : !!fix(r)],
    ['Pressure reported', r.press_hpa == null ? null : r.press_hpa > 0],
    ['Battery reading', r.battery_mv == null ? null : r.battery_mv > 0],
    ['Pad altitude ±1 m', r.alt_m == null ? null : Math.abs(r.alt_m) <= 1],
    ...(['roll_deg', 'pitch_deg', 'yaw_deg'] as const).map((k): [string, boolean | null] => [
      k + ' ±2°',
      r[k] == null ? null : Math.abs(r[k]) <= 2,
    ]),
    ['Fast v2 continuity', link.measured && link.percent != null ? link.missing === 0 : null],
    [
      'Version pair',
      !r.flight_version || !r.station_version
        ? null
        : r.flight_version === 'fc-2' && r.station_version === 'gs-2' && r.sequence != null,
    ],
  ];
  const fresh = source === 'Live';
  return (
    <div className="analysis">
      <small>
        {source} / {status}
      </small>
      <h2>
        {fresh
          ? checks.filter(([, v]) => v === true).length + ' / ' + checks.length + ' observed'
          : 'Checks paused'}
      </h2>
      <p>
        {r.flight_version ?? 'FC unknown'} · {r.station_version ?? 'GS unknown'} ·{' '}
        {r.sequence == null ? 'Unsequenced' : 'Fast v2'}
      </p>
      {checks.map(([k, v]) => (
        <div className="row" key={k}>
          <span>{k}</span>
          <b>{!fresh ? '—' : v == null ? 'Unknown' : v ? 'OK' : 'Check'}</b>
        </div>
      ))}
      <p>
        Current observations only. Verify alignment, linkage and power independently. This panel cannot
        authorize flight.
      </p>
    </div>
  );
}

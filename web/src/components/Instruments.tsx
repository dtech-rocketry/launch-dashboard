import { clock } from '../lib/clock';
import { useState } from 'react';
import { Charge, Tape, RollScale, Diagnostics, Brakes } from './Scales';
import { STATE_NAMES } from '../lib/telemetry';
import type { Session, Frame } from '../lib/session';
import { RocketView } from './RocketView';

const fmt = (x?: number | null, d = 1) => (x == null ? '—' : x.toFixed(d));
const flag = (v?: boolean | null) => (v == null ? '—' : v ? 'OK' : 'FAULT');
function Metric({ name, value, unit }: { name: string; value: string; unit?: string }) {
  return (
    <div>
      <small>{name}</small>
      <strong>
        {value} <em>{unit}</em>
      </strong>
    </div>
  );
}
export function Metrics({ r, feet = false }: { r?: Frame; feet?: boolean }) {
  const length = (v?: number | null) => (v == null ? null : v * (feet ? 3.280839895 : 1));
  const state = r?.flight_state;
  return (
    <>
      <section className="metrics">
        <Metric
          name={r?.burn != null ? 'Mission time' : 'FC uptime'}
          value={
            r?.burn != null ? 'T+' + clock(r.time - r.burn) : r?.uptime_s != null ? clock(r.uptime_s) : '—'
          }
        />
        <Metric name="Flight phase" value={state == null ? 'UNKNOWN' : STATE_NAMES[state]} />
        <Metric name="Altitude" value={fmt(length(r?.alt_m))} unit={feet ? 'ft' : 'm'} />
        <Metric name="Vertical speed" value={fmt(length(r?.velocity))} unit={feet ? 'ft/s' : 'm/s'} />
        <Metric name="Acceleration" value={fmt(r?.accel_g, 2)} unit="g" />
      </section>
      <nav>
        {STATE_NAMES.map((s, i) => (
          <span key={s} className={i === state ? 'current' : state != null && i < state ? 'past' : ''}>
            {s}
          </span>
        ))}
      </nav>
    </>
  );
}
export function Vehicle({ r, angle, stale }: { r?: Frame; angle: number | null; stale: boolean }) {
  const [mode, setMode] = useState('Orbit');
  const [depth, cut] = useState(0);
  const [ghost, pin] = useState<Frame | null>(null);
  const [inspect, inspectBrakes] = useState(false);
  const [preview, previewAngle] = useState<number | null>(null);
  const shown = inspect && preview != null ? preview : angle;
  const [annotate, labels] = useState(false);
  const [section, setSection] = useState(false);
  const [wire, setWire] = useState(false);
  const attitude = r && r.yaw_deg != null && r.pitch_deg != null && r.roll_deg != null && r.imu_ok !== false;
  return (
    <section className="vehicle">
      <h2>
        <button
          aria-pressed={inspect}
          onClick={() => {
            inspectBrakes(!inspect);
            previewAngle(null);
          }}
        >
          Brakes
        </button>
        <span className="grow" />
        <button aria-pressed={annotate} onClick={() => labels(!annotate)}>
          Labels
        </button>
        <button aria-pressed={section} onClick={() => setSection(!section)}>
          Section
        </button>
        <button title="Toggle wireframe" aria-pressed={wire} onClick={() => setWire(!wire)}>
          Wire
        </button>
      </h2>
      <div className="cadTools">
        <select aria-label="CAD view" value={mode} onChange={(e) => setMode(e.target.value)}>
          {['Orbit', 'Front', 'Side', 'Top', 'Axes', 'Hull', 'Flaps', 'Explode'].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <button
          disabled={!ghost && !attitude}
          aria-pressed={!!ghost}
          onClick={() => pin(ghost ? null : (r ?? null))}
        >
          {ghost ? 'Clear ghost' : 'Pin pose'}
        </button>
        {section && (
          <input
            aria-label="Section depth"
            type="range"
            min="-100"
            max="100"
            value={depth}
            onChange={(e) => cut(+e.target.value)}
          />
        )}
      </div>
      <div className="model">
        {!inspect && <RollScale roll={attitude ? r.yaw_deg : null} />}
        <Tape label="ALT / m" value={r?.alt_m} step={r?.alt_m != null && Math.abs(r.alt_m) > 300 ? 10 : 2} />
        <Tape label="V / m/s" value={r?.velocity} step={1} right />
        <RocketView
          mode={mode}
          depth={depth}
          ghost={ghost}
          brake={shown}
          focusBrakes={inspect}
          annotate={annotate}
          section={section}
          wire={wire}
          roll={attitude ? r.yaw_deg : null}
          pitch={attitude ? r.pitch_deg : null}
          yaw={attitude ? r.roll_deg : null}
        />
        <small>
          {attitude && stale ? 'Last known pose' : attitude ? 'IMU · relative to pad' : 'Reference pose'}
        </small>
        {inspect && (
          <b className="brakeRead">
            {preview != null
              ? 'PREVIEW'
              : angle == null
                ? 'NO MAPPING / DATA'
                : stale
                  ? 'LAST KNOWN'
                  : 'ENCODER EST.'}{' '}
            {shown != null ? shown.toFixed(1) + ' deg' : ''}
          </b>
        )}
        <span>Pad +Z ↑</span>
      </div>
      {inspect && (
        <div className="brakePreview">
          <button onClick={() => previewAngle(preview == null ? (angle ?? 0) : null)}>
            {preview == null ? 'Preview' : 'End preview'}
          </button>
          <input
            type="range"
            aria-label="Preview flap angle"
            min="0"
            max="90"
            value={shown ?? 0}
            disabled={preview == null}
            onChange={(e) => previewAngle(+e.target.value)}
          />
          <b>{r?.enc_count ?? '--'} ct</b>
        </div>
      )}
      <div className="angles">
        {['Roll', 'Pitch', 'Yaw'].map((a, i) => (
          <div key={a}>
            <small>{a}</small>
            {attitude ? fmt([r.yaw_deg, r.pitch_deg, r.roll_deg][i]) + '°' : '—'}
          </div>
        ))}
      </div>
    </section>
  );
}
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="row">
      <span>{label}</span>
      <b className={value === 'OK' ? 'ok' : value.includes('FAULT') ? 'fault' : ''}>{value}</b>
    </div>
  );
}
export function Systems({
  session,
  index,
  status,
  seek,
}: {
  session: Session;
  index: number;
  status: string;
  seek: (i: number) => void;
}) {
  const [tab, setTab] = useState('Systems');
  const { rows, events } = session;
  const r = rows[index],
    state = r?.flight_state;
  const prev = rows[Math.max(index - 50, 0)];
  const rate = prev && r.time > prev.time ? Math.min(index, 50) / (r.time - prev.time) : null;
  const eventList: number[] = [];
  for (let i = events.length - 1; i >= 0 && eventList.length < 80; i--)
    if (events[i] <= index) eventList.push(events[i]);
  return (
    <section className="systems">
      <h2>
        {['Systems', 'Events', 'Frame'].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </h2>
      <div className="scroll" key={tab}>
        {tab === 'Systems' ? (
          <>
            <Row label="Link" value={status.toUpperCase()} />
            <Row label="Sample rate" value={fmt(rate) + ' Hz'} />
            <Row label="Signal / SNR" value={fmt(r?.rssi_dbm, 0) + ' dBm / ' + fmt(r?.snr_db) + ' dB'} />
            <Diagnostics rows={rows} index={index} />
            <Row
              label="Battery"
              value={
                fmt(r?.battery_mv == null ? null : r.battery_mv / 1000, 2) +
                ' V · ' +
                fmt(r?.battery_percent, 0) +
                '%'
              }
            />
            <Charge pct={r?.battery_percent} />
            <Row label="IMU" value={flag(r?.imu_ok)} />
            <Row label="Barometer" value={flag(r?.bme_ok)} />
            <Row label="Power / LoRa" value={flag(r?.pmu_ok) + ' / ' + flag(r?.lora_ok)} />
            <Row
              label="GPS"
              value={
                r?.gps_fix == null ? '—' : r.gps_fix ? 'Fix · ' + fmt(r.gps_sats, 0) + ' sats' : 'No fix'
              }
            />
            <div className="brakeGroup">
              <Brakes />
              <div>
                <small>Airbrakes / schematic</small>
                <div>
                  {fmt(r?.enc_count, 0)} ct &nbsp; Motor{' '}
                  {r?.motor_on == null ? '?' : r.motor_on ? 'on' : 'off'}
                </div>
              </div>
            </div>
            <h3>
              {state == null ? 'Summary' : state >= 4 ? 'Recovery' : state < 2 ? 'Preflight' : 'Flight peaks'}
            </h3>
            {state != null && state >= 4 && (
              <Row label="GPS" value={fmt(r?.lat, 5) + ', ' + fmt(r?.lon, 5)} />
            )}
            {state != null && state < 2 && <Row label="Pressure" value={fmt(r?.press_hpa) + ' hPa'} />}
            <Row label="Peak altitude" value={fmt(r?.high) + ' m'} />
            <Row label="Speed / load" value={fmt(r?.speed) + ' m/s · ' + fmt(r?.load) + ' g'} />
          </>
        ) : tab === 'Frame' ? (
          <pre>{JSON.stringify(r ?? {}, null, 2)}</pre>
        ) : (
          <>
            {eventList.map((i) => (
              <button key={i} onClick={() => seek(i)}>
                {clock(rows[i].time)} {rows[i].gap ? 'Gap · ' : ''}
                {STATE_NAMES[rows[i].flight_state!]}
              </button>
            ))}
            <p>{session.detail}</p>
          </>
        )}
      </div>
    </section>
  );
}

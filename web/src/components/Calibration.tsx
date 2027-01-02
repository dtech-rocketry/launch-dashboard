import { useRef, useState } from 'react';
import { link, type Session } from '../lib/session';

export function Calibration({
  route,
  bridge,
  live,
  block,
}: {
  route: string | null;
  bridge: Session;
  live: boolean;
  block: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const latest = bridge.rows.at(-1);
  const reason = !live
    ? 'Requires live ground-station telemetry.'
    : latest?.simulated
      ? 'Simulation cannot calibrate hardware.'
      : latest?.flight_state !== 0
        ? 'Flight computer must be IDLE.'
        : block;
  const readings = live ? [latest?.yaw_deg, latest?.pitch_deg, latest?.roll_deg, latest?.alt_m] : [];
  async function run() {
    if (
      busy ||
      reason ||
      !confirm(
        'Keep the rocket still in its pad pose. Apply gyro bias, attitude trim and pressure zero on the connected flight computer?',
      )
    )
      return;
    if (
      link(bridge.status, bridge.last, Date.now()) !== 'receiving' ||
      bridge.rows.at(-1)?.flight_state !== 0
    )
      return;
    setBusy(true);
    setConfirmed(false);
    setMessage('Waiting for the flight computer. Keep the vehicle still.');
    try {
      const response = await fetch('command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'calibrate' }),
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        setMessage('Unconfirmed. ' + result.detail);
        return;
      }
      setMessage('Firmware replied. Checking new telemetry…');
      const after = bridge.dropped + bridge.rows.length;
      const deadline = Date.now() + 6500;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        const packets = bridge.rows.slice(Math.max(0, after - bridge.dropped));
        if (
          bridge.status !== 'connected' ||
          bridge.source !== 'gs' ||
          packets.some((p) => p.simulated || p.flight_state !== 0)
        )
          break;
        const last = packets.at(-1);
        if (!last || last.t - packets[0].t < 1000) continue;
        const recent = packets.filter((p) => last.t - p.t <= 1000);
        if (
          recent.length >= 3 &&
          last.t - recent[0].t >= 650 &&
          recent.every(
            (p, i) =>
              (!i || p.t - recent[i - 1].t <= 550) &&
              p.imu_ok === true &&
              p.bme_ok === true &&
              p.alt_m != null &&
              Math.abs(p.alt_m) <= 1 &&
              [p.roll_deg, p.pitch_deg, p.yaw_deg].every((x) => x != null && Math.abs(x) <= 2),
          )
        ) {
          setConfirmed(true);
          setMessage('Zero observed at ' + new Date().toLocaleTimeString() + '. ' + result.detail);
          return;
        }
      }
      setMessage('Firmware replied, but zero was not verified in telemetry. ' + result.detail);
    } catch {
      setMessage('No response from the bridge. Calibration unconfirmed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button onClick={() => dialog.current?.showModal()}>Pad zero</button>
      <dialog className="calibration" ref={dialog}>
        <h2>
          IMU & pad zero {route && ' / ' + route}
          <button onClick={() => dialog.current?.close()}>Close</button>
        </h2>
        <p>
          Keep the vehicle stationary in its upright pad pose. This sets gyro bias, the attitude reference and
          barometric altitude on the flight computer.
        </p>
        {['Roll · board Z', 'Pitch · board Y', 'Yaw · board X', 'Pad altitude'].map((label, i) => (
          <div key={label} className="row">
            <span>{label}</span>
            <b>{readings[i] == null ? '—' : readings[i].toFixed(2) + (i === 3 ? ' m' : '°')}</b>
          </div>
        ))}
        <p>Angles are relative to the pad. Z spin can drift. This does not establish compass heading.</p>
        <p>{reason || 'Live IDLE · IMU and barometer reporting'}</p>
        <button disabled={busy || !!reason} onClick={() => void run()}>
          {busy ? 'Calibrating…' : 'Calibrate IMU & zero pad'}
        </button>
        <p role="status" className={confirmed ? 'ok' : ''}>
          {message}
        </p>
        <p>
          Readback check only · all axes within ±2° and altitude within ±1 m over recent samples. These are
          display tolerances, not launch criteria.
        </p>
      </dialog>
    </>
  );
}

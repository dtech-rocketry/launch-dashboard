import type { Frame } from '../lib/session';

export function Tape({
  value,
  label,
  step,
  right = false,
}: {
  value?: number | null;
  label: string;
  step: number;
  right?: boolean;
}) {
  const v = value ?? 0;
  const base = Math.floor(v / step);
  return (
    <div className={'tape ' + (right ? 'right' : '')}>
      <span>{label}</span>
      <svg viewBox="0 0 66 240" aria-hidden>
        {value != null &&
          Array.from({ length: 53 }, (_, i) => {
            const tick = base + i - 26;
            const y = 120 - (tick - v / step) * 5;
            if (y < 6 || y > 234 || Math.abs(y - 120) < 17) return null;
            const major = tick % 5 === 0;
            return (
              <g key={tick} transform={'translate(0 ' + y + ')'}>
                <path
                  d={right ? 'M2 0h' + (major ? 14 : 6) : 'M64 0h-' + (major ? 14 : 6)}
                  stroke="currentColor"
                  opacity={major ? 1 : 0.45}
                />
                {major && (
                  <text x={right ? 21 : 45} textAnchor={right ? 'start' : 'end'} y="4" fill="currentColor">
                    {tick * step}
                  </text>
                )}
              </g>
            );
          })}
      </svg>
      <b>{value == null ? '—' : (right && v > 0 ? '+' : '') + v.toFixed(1)}</b>
    </div>
  );
}

export function RollScale({ roll }: { roll: number | null }) {
  return (
    <svg className="dial" viewBox="-150 -150 300 300" aria-label="Roll angle relative to pad">
      <circle r="131" stroke="currentColor" opacity=".25" fill="none" />
      {Array.from({ length: 120 }, (_, i) => (
        <path
          key={i}
          transform={'rotate(' + i * 3 + ')'}
          d={'M0 -131v' + (i % 10 === 0 ? 11 : i % 5 === 0 ? 7 : 3)}
          stroke="currentColor"
          opacity={i % 10 === 0 ? 0.85 : 0.35}
        />
      ))}
      {roll != null && <path transform={'rotate(' + roll + ')'} d="M0 -131l-5 -12h10z" fill="currentColor" />}
    </svg>
  );
}

export function Diagnostics({ rows, index }: { rows: Frame[]; index: number }) {
  const data = rows.slice(Math.max(0, index - 89), index + 1);
  const samples = data.map((r) => r.rssi_dbm).filter((v): v is number => v != null);
  const min = Math.min(-90, ...samples),
    max = Math.max(-50, ...samples);

  return (
    <>
      <svg
        className="signal"
        viewBox="0 0 270 26"
        preserveAspectRatio="none"
        aria-label="Last 90 signal samples. Crosses indicate gaps."
      >
        {data.map((r, i) => {
          const x = (90 - data.length + i) * 3 + 1;
          return r.gap ? (
            <path key={i} d={'M' + (x - 2) + ' 10l4 5m0 -5l-4 5'} stroke="currentColor" />
          ) : r.rssi_dbm != null ? (
            <path
              key={i}
              d={'M' + x + ' 25V' + (23 - (21 * (r.rssi_dbm - min)) / (max - min))}
              stroke="currentColor"
              strokeWidth="1.6"
            />
          ) : null;
        })}
      </svg>
    </>
  );
}
export function Charge({ pct }: { pct?: number | null }) {
  return (
    <div className="charge" aria-label="Battery level">
      {pct != null && <div style={{ width: Math.min(100, Math.max(0, pct)) + '%' }} />}
    </div>
  );
}
export function Brakes() {
  return (
    <svg className="brakes" viewBox="-30 -30 60 60" aria-label="Airbrake plan view, schematic only">
      <g fill="none" stroke="currentColor">
        <circle r="21" />
        <circle r="13" />
        {[0, 90, 180, 270].map((a) => (
          <path key={a} transform={'rotate(' + a + ')'} d="M-8 -20L-6 -27H6L8 -20M0 -18V-9" />
        ))}
      </g>
    </svg>
  );
}

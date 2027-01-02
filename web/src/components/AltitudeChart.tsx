import { useEffect, useRef } from 'react';
import { lookup, type Session, type Frame } from '../lib/session';
import { STATE_NAMES, niceStep } from '../lib/telemetry';

const plots = [
  ['alt_m', 'Altitude · m'],
  ['velocity', 'Vertical speed · m/s'],
  ['accel_g', 'Acceleration · g'],
] as const;
export function Profile({
  session,
  reference,
  start,
  end,
  index,
  seek,
  day,
}: {
  session: Session;
  reference: Session | null;
  start: number;
  end: number;
  index: number;
  seek: (i: number) => void;
  day: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const count = session.rows.length;
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const left = 58,
      right = 18;
    const rows = session.rows;
    const span = end - start;
    const first = lookup(rows, start),
      last = lookup(rows, end);
    function draw() {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (!w || !h) return;
      const dpr = devicePixelRatio;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.scale(dpr, dpr);
      const width = w - left - right;
      const x = (t: number) => left + (width * (t - start)) / span;
      const label = day ? '#444444' : '#bbbbbb',
        grid = day ? '#dedede' : '#222222',
        ink = day ? '#000000' : '#ffffff';
      ctx.font = '12px "Geist Mono Variable", monospace';
      function line(x1: number, y1: number, x2: number, y2: number, color: string) {
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      const dt = niceStep(span, Math.min(10, Math.max(3, Math.floor(width / 64))));
      for (let i = Math.ceil(start / dt); i <= Math.floor(end / dt); i++) {
        const t = i * dt;
        line(x(t), 25, x(t), h - 24, grid);
        ctx.textAlign = x(t) > w - 35 ? 'right' : 'center';
        ctx.fillStyle = label;
        ctx.fillText(Number(t.toFixed(2)) + 's', x(t), h - 6);
      }
      const height = h - 22;
      plots.forEach(([field, title], panel) => {
        const top = height * [0, 0.48, 0.74][panel] + 26,
          bottom = height * [0.48, 0.74, 1][panel] - 8;
        const traces: { points: (Frame | null)[]; color: string; shift: number }[] = [];
        let low = 0,
          high = 1;
        function trace(s: Session, color: string) {
          const points: (Frame | null)[] = [];
          const burn = session.rows[index]?.burn;
          const other = s.rows.at(-1)?.burn;
          const shift = s === session || burn == null || other == null ? 0 : burn - other;
          const a = lookup(s.rows, start - shift),
            b = lookup(s.rows, end - shift);
          const step = Math.max(1, Math.floor((b - a) / width));
          for (let i = a; i <= b && s.rows.length; i += step) {
            let min: Frame | undefined, max: Frame | undefined;
            for (let j = i; j < Math.min(i + step, b + 1); j++) {
              const r = s.rows[j],
                v = r[field];
              if (r.gap || v == null) {
                points.push(null);
                min = max = undefined;
              }
              if (v == null) continue;
              low = Math.min(low, v);
              high = Math.max(high, v);
              if (!min || v < min[field]!) min = r;
              if (!max || v > max[field]!) max = r;
            }
            if (min && max)
              points.push(...(min === max ? [min] : min.time < max.time ? [min, max] : [max, min]));
          }
          traces.push({ points, color, shift });
        }
        if (reference) trace(reference, day ? '#666666' : '#aaaaaa');
        trace(session, ink);
        const range = high - low;
        const step = niceStep(range, Math.max(2, Math.floor((bottom - top) / 30)));
        high = Math.ceil(high / step) * step;
        low = Math.floor(low / step) * step;
        const y = (v: number) => bottom - ((v - low) / (high - low)) * (bottom - top);
        ctx.fillStyle = label;
        ctx.textAlign = 'left';
        ctx.fillText(title, 14, top - 10);
        const divisions = Math.round((high - low) / step);
        const stride = Math.max(1, Math.ceil((16 * divisions) / (bottom - top)));
        for (let i = 0; i <= divisions; i += stride) {
          const v = low + step * i;
          line(left, y(v), w - right, y(v), grid);
          ctx.textAlign = 'right';
          ctx.fillText(String(Number(v.toFixed(2))), left - 8, y(v) + 4);
        }
        if (low < 0 && high > 0) {
          ctx.setLineDash([2, 3]);
          line(left, y(0), w - right, y(0), label);
          ctx.setLineDash([]);
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top - 1, width, bottom - top + 2);
        ctx.clip();
        for (const { points, color, shift } of traces) {
          ctx.beginPath();
          let pen = false;
          for (const r of points) {
            if (!r) {
              pen = false;
              continue;
            }
            if (pen) ctx.lineTo(x(r.time + shift), y(r[field]!));
            else ctx.moveTo(x(r.time + shift), y(r[field]!));
            pen = true;
          }
          ctx.strokeStyle = color;
          ctx.setLineDash(color === ink ? [] : [5, 4]);
          ctx.lineWidth = color === ink ? 1.65 : 1.25;
          ctx.stroke();
        }
        ctx.restore();
        const r = rows[index];
        if (r && r.time >= start && r.time <= end) {
          const v = r[field];
          line(x(r.time), top, x(r.time), bottom, label);
          if (v != null) {
            ctx.fillStyle = ink;
            ctx.beginPath();
            ctx.arc(x(r.time), y(v), 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      });
      let prev = left + 85;
      for (const i of session.events) {
        if (i < first || i > last) continue;
        const r = rows[i],
          px = x(r.time);
        if (px < prev + 60 || px > w - 50) continue;
        prev = px;
        ctx.fillStyle = label;
        ctx.textAlign = 'left';
        ctx.fillText(r.gap ? 'GAP' : (STATE_NAMES[r.flight_state!] ?? '?'), px, 16);
        ctx.setLineDash([3, 5]);
        line(px, 24, px, h - 26, label);
        ctx.setLineDash([]);
      }
      if (!count) {
        ctx.fillStyle = label;
        ctx.textAlign = 'center';
        ctx.fillText('Awaiting telemetry', w / 2, h * 0.24);
      }
    }
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    function inspect(e: PointerEvent) {
      const t =
        start +
        (span * (e.clientX - canvas.getBoundingClientRect().left - left)) /
          (canvas.clientWidth - left - right);
      if (rows.length) seek(lookup(rows, t));
    }
    canvas.onpointerdown = (e) => {
      canvas.setPointerCapture(e.pointerId);
      inspect(e);
    };
    canvas.onpointermove = (e) => {
      if (!e.buttons && rows.length) {
        const bounds = canvas.getBoundingClientRect();
        const t = start + (span * (e.clientX - bounds.left - left)) / (bounds.width - left - right);
        const row = rows[lookup(rows, t)];
        canvas.title =
          row.time.toFixed(3) +
          ' s / ' +
          (row.alt_m ?? '--') +
          ' m / ' +
          (row.velocity?.toFixed(2) ?? '--') +
          ' m/s / ' +
          (row.accel_g ?? '--') +
          ' g';
      }
      if (e.buttons) inspect(e);
    };
    return () => {
      observer.disconnect();
      canvas.onpointerdown = canvas.onpointermove = null;
    };
  }, [count, session, reference, start, end, index, seek, day]);
  return (
    <canvas
      className="profile"
      ref={ref}
      aria-label="Altitude, vertical speed and acceleration by session time. Drag to review."
    />
  );
}

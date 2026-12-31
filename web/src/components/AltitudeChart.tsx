import { useEffect, useRef } from 'react';
import type { Sample } from '@/hooks/use-dashboard';
import { niceMax, niceStep } from '@/lib/telemetry';

interface AltitudeChartProps {
  samples: Sample[];
  peak: number;
  maxAlt: number;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function AltitudeChart({ samples, peak, maxAlt }: AltitudeChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef({ samples, peak, maxAlt });
  dataRef.current = { samples, peak, maxAlt };
  const drawRef = useRef<() => void>(() => {});

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    let raf = 0;
    const draw = () => {
      raf = 0;
      const rect = wrap.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const { samples: data, peak: pk, maxAlt: ma } = dataRef.current;
      const pad = { l: 46, r: 16, t: 10, b: 28 };
      const pw = w - pad.l - pad.r;
      const ph = h - pad.t - pad.b;
      if (pw < 20 || ph < 20) return;

      const mono = '"Geist Mono Variable", ui-monospace, monospace';

      if (!data.length) {
        ctx.fillStyle = 'rgba(255,255,255,0.38)';
        ctx.font = `500 12px ${mono}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('NO ALTITUDE SAMPLES YET', pad.l + pw / 2, pad.t + ph / 2 - 8);
        ctx.fillStyle = 'rgba(255,255,255,0.25)';
        ctx.font = `500 10px ${mono}`;
        ctx.fillText('WAITING FOR TELEMETRY — OR PRESS DEMO FLIGHT', pad.l + pw / 2, pad.t + ph / 2 + 10);
        // baseline grid so the panel still reads as a chart
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
          const y = Math.round(pad.t + (ph * i) / 4) + 0.5;
          ctx.beginPath();
          ctx.moveTo(pad.l, y);
          ctx.lineTo(pad.l + pw, y);
          ctx.stroke();
        }
        return;
      }

      const t0 = data[0].t;
      const tLast = data[data.length - 1].t;
      const xSpan = Math.max(10, tLast - t0);
      const xMax = Math.max(10, niceMax(xSpan * 1.04, 5));
      const dataMax = Math.max(pk, ma, ...data.map((s) => s.alt));
      const yMax = niceMax(Math.max(10, dataMax * 1.15), 4);

      const xOf = (t: number) => pad.l + ((t - t0) / xMax) * pw;
      const yOf = (alt: number) => pad.t + ph - (Math.max(0, Math.min(alt, yMax)) / yMax) * ph;

      // horizontal grid + y labels
      ctx.lineWidth = 1;
      ctx.font = `500 10.5px ${mono}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const yStep = niceStep(yMax, 4);
      for (let v = 0; v <= yMax + 1e-9; v += yStep) {
        const y = Math.round(yOf(v)) + 0.5;
        ctx.strokeStyle = v === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.07)';
        ctx.beginPath();
        ctx.moveTo(pad.l, y);
        ctx.lineTo(pad.l + pw, y);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.42)';
        ctx.fillText(yStep < 1 ? v.toFixed(1) : String(Math.round(v)), pad.l - 8, y);
      }

      // vertical grid + x labels
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const xStep = niceStep(xMax, Math.max(4, Math.floor(pw / 92)));
      for (let v = 0; v <= xMax + 1e-9; v += xStep) {
        const x = Math.round(pad.l + (v / xMax) * pw) + 0.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.05)';
        ctx.beginPath();
        ctx.moveTo(x, pad.t);
        ctx.lineTo(x, pad.t + ph);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.42)';
        ctx.fillText(xStep < 1 ? v.toFixed(1) : String(Math.round(v)), x, pad.t + ph + 7);
      }
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(255,255,255,0.3)';
      ctx.font = `500 9.5px ${mono}`;
      ctx.fillText('T+ SECONDS', w - 4, h - 3);

      // area fill
      const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + ph);
      grad.addColorStop(0, 'rgba(255,255,255,0.26)');
      grad.addColorStop(1, 'rgba(255,255,255,0.0)');
      ctx.beginPath();
      for (let i = 0; i < data.length; i++) {
        const x = xOf(data[i].t);
        const y = yOf(data[i].alt);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      if (data.length > 1) {
        ctx.save();
        ctx.lineTo(xOf(data[data.length - 1].t), pad.t + ph);
        ctx.lineTo(xOf(data[0].t), pad.t + ph);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
      }

      // line
      if (data.length > 1) {
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < data.length; i++) {
          const x = xOf(data[i].t);
          const y = yOf(data[i].alt);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.9;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.shadowColor = 'rgba(255,255,255,0.45)';
        ctx.shadowBlur = 10;
        ctx.stroke();
        ctx.restore();
      }

      // apogee reference line
      const apogee = Math.max(pk, ma);
      if (apogee > 0) {
        const py = Math.round(yOf(apogee)) + 0.5;
        if (py > pad.t + 2) {
          ctx.save();
          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(pad.l, py);
          ctx.lineTo(pad.l + pw, py);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          ctx.font = `600 10px ${mono}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`APOGEE ${apogee.toFixed(1)} m`, pad.l + 6, py - 4);
          ctx.restore();
        }
      }

      // last point + label chip
      const last = data[data.length - 1];
      const lx = Math.max(pad.l + 6, Math.min(xOf(last.t), pad.l + pw - 4));
      const ly = Math.max(pad.t + 4, Math.min(yOf(last.alt), pad.t + ph - 4));
      ctx.beginPath();
      ctx.arc(lx, ly, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.stroke();

      const label = `${last.alt.toFixed(1)} m`;
      ctx.font = `600 11px ${mono}`;
      const tw = ctx.measureText(label).width + 12;
      let bx = lx + 10;
      if (bx + tw > pad.l + pw) bx = lx - 10 - tw;
      let by = ly - 26;
      if (by < pad.t + 2) by = ly + 10;
      roundRect(ctx, bx, by, tw, 19, 5);
      ctx.fillStyle = 'rgba(0,0,0,0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 6, by + 10);
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    drawRef.current = schedule;
    schedule();
    const ro = new ResizeObserver(schedule);
    ro.observe(wrap);
    window.addEventListener('resize', schedule);
    return () => {
      drawRef.current = () => {};
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, []);

  // Redraw when the telemetry data changes (the samples array is mutated in place by the store).
  useEffect(() => {
    drawRef.current();
  }, [samples, peak, maxAlt, samples.length]);

  return (
    <div ref={wrapRef} className="relative h-full w-full">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" role="img" aria-label="Altitude over time chart" />
    </div>
  );
}

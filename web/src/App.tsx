import {
  Activity,
  ArrowDownToLine,
  BarChart3,
  CircleGauge,
  Crosshair,
  Download,
  Gauge,
  Play,
  Radio,
  Ruler,
  ShieldCheck,
  Square,
  Timer,
  Trash2,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AltitudeChart } from '@/components/AltitudeChart';
import { RocketView } from '@/components/RocketView';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useDashboard, type DashboardSnapshot, type EventItem } from '@/hooks/use-dashboard';
import {
  STATE_DESCRIPTIONS,
  STATE_NAMES,
  clamp,
  fmtClock,
  fmtEventTime,
  fmtNum,
  fmtUptime,
  niceMax,
} from '@/lib/telemetry';

/* ------------------------------------------------------------------ *
 *  Small building blocks
 * ------------------------------------------------------------------ */
function SectionLabel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <span className={`text-[10px] font-semibold uppercase tracking-[0.18em] text-neutral-500 ${className}`}>
      {children}
    </span>
  );
}

type FlagTone = 'ok' | 'warn' | 'bad' | 'idle';

function FlagBadge({ tone, children }: { tone: FlagTone; children: ReactNode }) {
  const cls =
    tone === 'ok'
      ? 'border-white bg-white text-black'
      : tone === 'warn'
        ? 'border-white/45 bg-white/10 text-white'
        : tone === 'bad'
          ? 'border-dashed border-white/35 bg-transparent text-neutral-400'
          : 'border-white/10 bg-transparent text-neutral-500';
  return (
    <Badge
      variant="outline"
      className={`h-[18px] rounded-md px-1.5 py-0 text-[9px] font-bold uppercase tracking-[0.1em] ${cls}`}
    >
      {children}
    </Badge>
  );
}

function Kpi({
  label,
  icon,
  value,
  unit,
  sub,
}: {
  label: string;
  icon: ReactNode;
  value: string;
  unit: string;
  sub: string;
}) {
  return (
    <Card size="sm" className="gap-0 rounded-xl py-2.5 ring-white/10">
      <CardContent className="px-3">
        <div className="flex items-center justify-between">
          <SectionLabel className="text-[9.5px] tracking-[0.15em]">{label}</SectionLabel>
          <span className="text-neutral-600">{icon}</span>
        </div>
        <div className="mt-1.5 font-mono text-[25px] leading-none font-semibold tracking-tight tabular-nums text-white">
          {value}
          <span className="ml-1 font-sans text-[11px] font-medium text-neutral-500">{unit}</span>
        </div>
        <div className="mt-1.5 truncate text-[10.5px] leading-none text-neutral-500">{sub}</div>
      </CardContent>
    </Card>
  );
}

function SensorCard({
  title,
  flag,
  tone,
  value,
  unit,
  sub,
  bar,
  tip,
}: {
  title: string;
  flag: string;
  tone: FlagTone;
  value: string;
  unit?: string;
  sub: ReactNode;
  bar?: number | null;
  tip?: string;
}) {
  const card = (
    <Card size="sm" className="h-full gap-0 rounded-xl py-2 ring-white/10">
      <CardContent className="flex h-full flex-col px-3">
        <div className="flex items-center justify-between gap-1.5">
          <SectionLabel className="truncate text-[9px] tracking-[0.13em]">{title}</SectionLabel>
          <FlagBadge tone={tone}>{flag}</FlagBadge>
        </div>
        <div className="mt-1.5 font-mono text-[19px] leading-none font-semibold tabular-nums text-white">
          {value}
          {unit ? <span className="ml-1 font-sans text-[10px] font-medium text-neutral-500">{unit}</span> : null}
        </div>
        {bar !== undefined && bar !== null ? (
          <Progress value={Math.max(0, Math.min(100, bar))} className="mt-1.5 h-1 bg-white/10" />
        ) : null}
        <div className="mt-1.5 text-[10px] leading-[1.35] text-neutral-500">{sub}</div>
      </CardContent>
    </Card>
  );
  if (!tip) return card;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{card}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-[240px] border border-white/15 bg-neutral-950 text-[11px] text-neutral-300">
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

/* ------------------------------------------------------------------ *
 *  Top bar
 * ------------------------------------------------------------------ */
function TopBar({ snap }: { snap: DashboardSnapshot }) {
  const pill =
    snap.source === 'gs'
      ? { label: 'LIVE', cls: 'border-white bg-white text-black' }
      : snap.source === 'demo'
        ? { label: 'DEMO', cls: 'border-white/60 bg-white/10 text-white' }
        : snap.source === 'replay'
          ? { label: 'REPLAY', cls: 'border-white/60 bg-white/10 text-white' }
          : { label: 'OFFLINE', cls: 'border-white/20 bg-transparent text-neutral-400' };
  const rec = snap.rec;
  const detail = snap.localDemo
    ? 'in-browser simulation'
    : snap.bridgeDetail ||
      (snap.source === 'none' ? 'waiting for ground station' : snap.bridgeState);

  const clockSec =
    snap.uptime == null ? null : snap.liftoffT != null ? Math.max(0, snap.uptime - snap.liftoffT) : 0;

  return (
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-white/10 px-4">
      <div className="flex items-center gap-2.5">
        <div className="grid size-8 place-items-center rounded-lg border border-white/15 bg-white/[0.04]">
          <Crosshair className="size-4 text-white" strokeWidth={1.75} />
        </div>
        <div className="leading-tight">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.22em] text-neutral-500">
            DTech Rocketry
          </div>
          <div className="text-[14px] font-semibold tracking-tight text-white">Launch Dashboard</div>
        </div>
      </div>

      <Separator orientation="vertical" className="h-6 bg-white/10" />

      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <Badge
          variant="outline"
          className={`h-[22px] gap-1.5 rounded-full px-2.5 text-[10px] font-bold tracking-[0.14em] ${pill.cls}`}
        >
          <span
            className={`inline-block size-1.5 rounded-full ${snap.source === 'none' ? 'bg-neutral-500' : 'bg-current'} ${
              snap.source !== 'none' && !snap.stale ? 'animate-pulse' : ''
            }`}
          />
          {pill.label}
        </Badge>
        <span className="truncate text-[11.5px] text-neutral-500">{detail}</span>
      </div>

      <div className="flex items-center gap-4">
        <div className="hidden items-center gap-2 console:flex">
          <Radio className="size-3.5 text-neutral-500" />
          <span className="font-mono text-[11px] tabular-nums text-neutral-300">
            {rec?.rssi_dbm != null ? `${rec.rssi_dbm.toFixed(1)} dBm` : '— dBm'}
            <span className="mx-1.5 text-neutral-700">/</span>
            <span className="text-neutral-500">
              SNR {rec?.snr_db != null ? `${rec.snr_db.toFixed(1)} dB` : '—'}
            </span>
          </span>
        </div>
        <div className="hidden items-center gap-2 console:flex">
          <Timer className="size-3.5 text-neutral-500" />
          <span className="font-mono text-[11px] tabular-nums text-neutral-400">
            FC {fmtUptime(snap.uptime)}
          </span>
        </div>
        <Separator orientation="vertical" className="hidden h-6 bg-white/10 console:block" />
        <div className="text-right leading-none">
          <div className="text-[9px] font-semibold uppercase tracking-[0.2em] text-neutral-500">Mission</div>
          <div className="mt-1 font-mono text-[22px] leading-none font-semibold tabular-nums tracking-tight text-white">
            {fmtClock(clockSec)}
          </div>
        </div>
      </div>
    </header>
  );
}

/* ------------------------------------------------------------------ *
 *  Left column: state hero, event log, actions
 * ------------------------------------------------------------------ */
function StateCard({ snap }: { snap: DashboardSnapshot }) {
  const st = snap.state ?? 0;
  const name = STATE_NAMES[st] ?? 'IDLE';
  const desc = STATE_DESCRIPTIONS[st] ?? '';
  const stateT =
    snap.uptime != null && snap.stateSince != null ? Math.max(0, snap.uptime - snap.stateSince) : null;

  return (
    <Card className="relative shrink-0 gap-0 overflow-hidden rounded-xl ring-white/10">
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/50 to-transparent" />
      <CardContent className="px-4 pt-3.5 pb-3.5">
        <div className="flex items-center justify-between">
          <SectionLabel>Flight state</SectionLabel>
          <span className="font-mono text-[10px] text-neutral-500">
            PHASE {String(st + 1).padStart(2, '0')} / 06
          </span>
        </div>
        <div className="mt-1.5 text-[clamp(2.5rem,5.6vh,4.4rem)] leading-[0.95] font-semibold tracking-[-0.02em] text-white">
          {name}
        </div>
        <p className="mt-2 text-[12px] leading-snug text-neutral-400">{desc}</p>

        <div className="mt-3 grid grid-cols-3 gap-2">
          <div className="rounded-lg border border-white/10 bg-white/[0.025] px-2.5 py-1.5">
            <div className="text-[9px] font-semibold uppercase tracking-[0.12em] text-neutral-500">In state</div>
            <div className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums text-white">
              {stateT == null ? '—' : `${stateT.toFixed(1)}s`}
            </div>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/[0.025] px-2.5 py-1.5">
            <div className="text-[9px] font-semibold uppercase tracking-[0.12em] text-neutral-500">Packets</div>
            <div className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums text-white">{snap.packets}</div>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/[0.025] px-2.5 py-1.5">
            <div className="text-[9px] font-semibold uppercase tracking-[0.12em] text-neutral-500">Rate</div>
            <div className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums text-white">
              {snap.rateHz == null ? '—' : `${snap.rateHz.toFixed(1)}Hz`}
            </div>
          </div>
        </div>

        <Separator className="my-3.5 bg-white/10" />

        <ol className="grid grid-cols-6 gap-1">
          {STATE_NAMES.map((label, i) => {
            const active = i === st;
            const done = i < st;
            return (
              <li key={label} className="flex flex-col items-center gap-1.5">
                <div className="flex w-full items-center">
                  <span className={`h-px flex-1 ${i === 0 ? 'bg-transparent' : done || active ? 'bg-white/60' : 'bg-white/10'}`} />
                  <span
                    className={`size-1.5 rounded-full ${
                      active ? 'bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]' : done ? 'bg-white/60' : 'bg-white/15'
                    }`}
                  />
                  <span className={`h-px flex-1 ${i === 5 ? 'bg-transparent' : i < st ? 'bg-white/60' : 'bg-white/10'}`} />
                </div>
                <span
                  className={`w-full rounded-md py-0.5 text-center text-[9px] font-bold uppercase tracking-[0.08em] ${
                    active
                      ? 'bg-white text-black'
                      : done
                        ? 'text-neutral-300'
                        : 'text-neutral-600'
                  }`}
                >
                  {label}
                </span>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

function eventTone(ev: EventItem): string {
  if (ev.kind === 'good') return 'text-white';
  if (ev.kind === 'warn') return 'text-neutral-200';
  if (ev.kind === 'bad') return 'text-neutral-400';
  return 'text-neutral-400';
}

function EventLog({ snap }: { snap: DashboardSnapshot }) {
  return (
    <Card className="flex max-h-[430px] min-h-[240px] flex-col gap-0 rounded-xl py-0 ring-white/10 console:max-h-none console:min-h-0 console:flex-1">
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-2.5">
        <SectionLabel>Event log</SectionLabel>
        <span className="font-mono text-[10px] text-neutral-500">
          {snap.events.length} {snap.events.length === 1 ? 'EVENT' : 'EVENTS'}
        </span>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {snap.events.length === 0 ? (
          <div className="px-4 py-6 text-[11.5px] text-neutral-600">Events will appear here.</div>
        ) : (
          <ul className="py-1">
            {snap.events.map((ev) => (
              <li key={ev.id} className="flex items-baseline gap-2.5 px-4 py-[5px]">
                <span className="w-11 shrink-0 font-mono text-[10px] tabular-nums text-neutral-600">
                  {fmtEventTime(ev.t)}
                </span>
                <span
                  className={`inline-block size-1 shrink-0 translate-y-[-1px] rounded-full ${
                    ev.kind === 'warn' ? 'bg-white' : ev.kind === 'good' ? 'bg-white/80' : 'bg-white/25'
                  }`}
                />
                <span className={`text-[11.5px] leading-snug ${eventTone(ev)}`}>{ev.text}</span>
              </li>
            ))}
          </ul>
        )}
      </ScrollArea>
    </Card>
  );
}

/* ------------------------------------------------------------------ *
 *  Right column: KPIs, live sensors, summary
 * ------------------------------------------------------------------ */
function RightColumn({ snap }: { snap: DashboardSnapshot }) {
  const rec = snap.rec;
  // rocket-convention attitude (see App): roll = FC yaw_deg, yaw = FC roll_deg
  const attRoll = rec?.yaw_deg ?? null;
  const attPitch = rec?.pitch_deg ?? null;
  const st = snap.state ?? 0;
  const alt = snap.samples.length ? snap.samples[snap.samples.length - 1].alt : null;
  const hasAlt = alt != null;
  const apogee = snap.peak > 0 ? snap.peak : snap.maxAlt > 0 ? snap.maxAlt : null;
  const ageS = snap.packets > 0 ? Math.max(0, (snap.wallNow - snap.lastPacketWall) / 1000) : null;

  return (
    <section className="col-span-12 flex flex-col gap-3 console:col-span-3 console:min-h-0">
      <div className="grid shrink-0 grid-cols-2 gap-3">
        <Kpi
          label="Distance from pad"
          icon={<Ruler className="size-3.5" />}
          value={hasAlt ? fmtNum(alt, 1) : '-'}
          unit="m"
          sub={hasAlt ? 'zeroed at the pad' : 'waiting for baro data'}
        />
        <Kpi
          label="Apogee"
          icon={<TriangleAlert className="size-3.5" />}
          value={apogee == null ? '—' : fmtNum(apogee, 1)}
          unit="m"
          sub={apogee == null ? 'peak altitude' : st === 4 || st === 5 ? 'final apogee' : 'live peak'}
        />
        <Kpi
          label="Vert. speed"
          icon={<Gauge className="size-3.5" />}
          value={snap.velEma == null ? '—' : `${snap.velEma >= 0 ? '+' : ''}${fmtNum(snap.velEma, 1)}`}
          unit="m/s"
          sub={
            snap.velEma == null
              ? 'derived from altitude'
              : snap.velEma > 0.4
                ? '▲ climbing'
                : snap.velEma < -0.4
                  ? '▼ descending'
                  : '● near zero'
          }
        />
        <Kpi
          label="Vert. accel"
          icon={<Activity className="size-3.5" />}
          value={rec?.accel_g == null ? '—' : `${rec.accel_g >= 0 ? '+' : ''}${fmtNum(rec.accel_g, 2)}`}
          unit="g"
          sub={rec?.accel_g == null ? 'no IMU data in stream' : '1 g removed'}
        />
        <Kpi
          label="Battery"
          icon={<Zap className="size-3.5" />}
          value={rec && rec.battery_mv > 100 ? (rec.battery_mv / 1000).toFixed(2) : '—'}
          unit="V"
          sub={
            !rec
              ? 'waiting for power telemetry'
              : rec.battery_percent != null
                ? `${rec.battery_percent}% SOC · VBUS ${(rec.vbus_mv / 1000).toFixed(2)} V`
                : rec.vbus_mv > 4000
                  ? `USB powered (${(rec.vbus_mv / 1000).toFixed(2)} V) · no battery`
                  : 'battery percent unavailable'
          }
        />
        <Kpi
          label="Link"
          icon={<Radio className="size-3.5" />}
          value={snap.packets === 0 ? (snap.source === 'none' ? 'OFFLINE' : 'WAIT') : snap.stale ? 'STALE' : 'NOMINAL'}
          unit=""
          sub={
            snap.packets === 0
              ? snap.source === 'none'
                ? 'no data source'
                : 'no packets yet'
              : snap.stale
                ? `no packet for ${Math.round(ageS ?? 0)} s`
                : `last packet ${(ageS ?? 0).toFixed(1)} s ago`
          }
        />
      </div>

      <Separator className="bg-white/10" />

      <div className="grid grid-cols-2 gap-3 console:min-h-0 console:flex-1 console:grid-rows-3">
        <SensorCard
          title="IMU · accel"
          value={rec?.accel_g == null ? '—' : `${rec.accel_g >= 0 ? '+' : ''}${rec.accel_g.toFixed(2)}`}
          unit="g"
          flag={rec?.imu_ok === true ? 'OK' : rec?.imu_ok === false ? 'FAULTY' : 'NO DATA'}
          tone={rec?.imu_ok === true ? 'ok' : rec?.imu_ok === false ? 'bad' : 'idle'}
          sub={
            rec?.imu_ok === false
              ? 'QMI8658 not responding — power-cycle the board once'
              : attRoll != null && attPitch != null
                ? `attitude ${attRoll >= 0 ? '+' : ''}${attRoll.toFixed(1)}° roll · ${attPitch >= 0 ? '+' : ''}${attPitch.toFixed(1)}° pitch`
                : 'vertical axis · 1 g removed'
          }
        />
        <SensorCard
          title="Baro · BME"
          value={rec?.baro_m == null ? '—' : rec.baro_m.toFixed(2)}
          unit="m"
          flag={rec?.bme_ok === true ? 'OK' : rec?.bme_ok === false ? 'FAULTY' : 'NO DATA'}
          tone={rec?.bme_ok === true ? 'ok' : rec?.bme_ok === false ? 'bad' : 'idle'}
          sub={
            rec?.baro_m == null
              ? 'pressure — · temp —'
              : `${rec.press_hpa != null ? rec.press_hpa.toFixed(2) : '—'} hPa · ${rec.temp_c != null ? rec.temp_c.toFixed(2) : '—'} °C`
          }
        />
        <SensorCard
          title="GPS · L76K"
          value={
            rec?.gps_fix == null
              ? '—'
              : rec.gps_fix === 0
                ? 'NO FIX'
                : rec.gps_fix === 1
                  ? '3D FIX'
                  : rec.gps_fix === 2
                    ? 'DGPS'
                    : `FIX ${rec.gps_fix}`
          }
          flag={rec?.gps_sats != null ? `${rec.gps_sats} SATS` : 'NO DATA'}
          tone={rec?.gps_fix != null ? (rec.gps_fix > 0 ? 'ok' : 'warn') : 'idle'}
          sub={
            rec?.gps_fix == null ? (
              'satellites — used · — in view'
            ) : rec.gps_fix > 0 && rec.lat != null && rec.lon != null ? (
              <>
                {rec.gps_sats ?? 0} used · {rec.gps_view ?? '—'} in view · alt{' '}
                {rec.gps_alt_m != null ? `${rec.gps_alt_m.toFixed(0)} m` : '—'}
                <br />
                <span className="font-mono text-neutral-400">
                  {rec.lat.toFixed(5)}, {rec.lon.toFixed(5)}
                </span>
              </>
            ) : (
              `${rec.gps_sats ?? 0} used · ${rec.gps_view ?? '—'} in view`
            )
          }
        />
        <SensorCard
          title="PMU · AXP2101"
          value={
            !rec ? '—' : rec.battery_mv > 100 ? (rec.battery_mv / 1000).toFixed(2) : (rec.vbus_mv / 1000).toFixed(2)
          }
          unit="V"
          flag={rec?.pmu_ok === true ? 'OK' : rec?.pmu_ok === false ? 'FAULTY' : 'NO DATA'}
          tone={rec?.pmu_ok === true ? 'ok' : rec?.pmu_ok === false ? 'bad' : 'idle'}
          bar={rec?.battery_percent != null ? rec.battery_percent : null}
          sub={
            !rec
              ? 'VBUS — · VSYS —'
              : `${rec.battery_mv > 100 ? `SOC ${rec.battery_percent ?? '—'}% · ` : 'USB · no battery · '}VBUS ${(rec.vbus_mv / 1000).toFixed(2)} · VSYS ${
                  rec.vsys_mv != null ? (rec.vsys_mv / 1000).toFixed(2) : '—'
                } V`
          }
        />
        <SensorCard
          title="LoRa link"
          value={rec?.rssi_dbm == null ? '—' : rec.rssi_dbm.toFixed(1)}
          unit="dBm"
          flag={
            rec?.rssi_dbm == null
              ? 'NO DATA'
              : rec.rssi_dbm > -100
                ? 'GOOD'
                : rec.rssi_dbm > -115
                  ? 'WEAK'
                  : 'BAD'
          }
          tone={
            rec?.rssi_dbm == null ? 'idle' : rec.rssi_dbm > -100 ? 'ok' : rec.rssi_dbm > -115 ? 'warn' : 'bad'
          }
          bar={rec?.rssi_dbm == null ? null : clamp(((rec.rssi_dbm + 125) / 95) * 100, 4, 100)}
          sub={`SNR ${rec?.snr_db != null ? `${rec.snr_db.toFixed(2)} dB` : '—'} · ${snap.packets} pkts · downlink`}
        />
        <SensorCard
          title="Encoder"
          value={rec?.enc_count == null ? '—' : String(rec.enc_count)}
          unit="cnt"
          flag={rec?.enc_count == null ? 'NO DATA' : rec.motor_on ? 'RUNNING' : 'IDLE'}
          tone={rec?.enc_count == null ? 'idle' : rec.motor_on ? 'warn' : 'ok'}
          sub={rec?.motor_on ? 'motor running · DRV8838 EN high' : 'motor idle · DRV8838 EN low'}
        />
      </div>

      <Separator className="bg-white/10" />

      <Card size="sm" className="shrink-0 gap-0 rounded-xl py-2.5 ring-white/10">
        <CardContent className="px-3.5">
          <div className="flex items-center justify-between">
            <SectionLabel>Flight summary</SectionLabel>
            <span className="font-mono text-[10px] text-neutral-500">THIS FLIGHT</span>
          </div>
          <div className="mt-2 grid grid-cols-4 gap-2">
            {[
              { label: 'Max alt', value: snap.maxAlt > 0 ? `${snap.maxAlt.toFixed(1)} m` : '—' },
              { label: 'Max spd', value: snap.maxVel > 0 ? `${snap.maxVel.toFixed(1)} m/s` : '—' },
              { label: 'Max g', value: snap.maxAccel > 0 ? `${snap.maxAccel.toFixed(2)} g` : '—' },
              { label: 'Min bat', value: snap.minBatt != null ? `${snap.minBatt.toFixed(2)} V` : '—' },
            ].map((it) => (
              <div key={it.label} className="rounded-lg border border-white/10 bg-white/[0.025] px-2.5 py-1.5">
                <div className="text-[9px] font-semibold uppercase tracking-[0.12em] text-neutral-500">{it.label}</div>
                <div className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap text-white">
                  {it.value}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </section>
  );
}

/* ------------------------------------------------------------------ *
 *  App
 * ------------------------------------------------------------------ */
const DESIGN_W = 1560;
const DESIGN_H = 860;

/**
 * Desktop fitting logic:
 *  - viewport >= 1560x860 : fluid single-screen console (fills the window)
 *  - 1000x600 .. 1560x860 : the console is rendered at a fixed 1560x860 design
 *    size and scaled down with a CSS transform so *everything* fits on screen
 *    without scrolling or overlapping (1366x650, 1536x740, 1280x720, ...)
 *  - smaller than 1000x600 : stacked, naturally scrolling layout
 */
function useFitLayout() {
  const [vp, setVp] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const desktop = vp.w >= 1000 && vp.h >= 600;
  if (!desktop) return { desktop: false, fluid: false, scale: 1, ox: 0, oy: 0 };
  if (vp.w >= DESIGN_W && vp.h >= DESIGN_H) return { desktop: true, fluid: true, scale: 1, ox: 0, oy: 0 };
  const scale = Math.min(vp.w / DESIGN_W, vp.h / DESIGN_H);
  return {
    desktop: true,
    fluid: false,
    scale,
    ox: Math.max(0, (vp.w - DESIGN_W * scale) / 2),
    oy: Math.max(0, (vp.h - DESIGN_H * scale) / 2),
  };
}

export default function App() {
  const { snap, startDemo, stopDemo, clear, downloadCsv } = useDashboard();
  const fit = useFitLayout();
  const rec = snap.rec;
  // Flight-computer telemetry names rotations by the board axes: roll_deg is
  // about body X (lateral lean), pitch_deg about body Y, yaw_deg about body Z
  // (the rocket's longitudinal axis). In rocket terms the spin about the long
  // axis is ROLL and the sideways lean about body X is YAW, so map them here:
  const attRoll = rec?.yaw_deg ?? null; // FC yaw_deg (body Z)  -> rocket roll
  const attPitch = rec?.pitch_deg ?? null; // FC pitch_deg (body Y) -> rocket pitch
  const attYaw = rec?.roll_deg ?? null; // FC roll_deg (body X) -> rocket yaw
  const [zero, setZero] = useState<'idle' | 'sending' | 'done' | 'failed'>('idle');
  const sendZero = useCallback(async () => {
    if (zero === 'sending') return;
    setZero('sending');
    let ok = false;
    try {
      const res = await fetch('command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'zero' }),
      });
      const data = (await res.json()) as { ok?: boolean };
      ok = !!data.ok;
    } catch {
      ok = false;
    }
    setZero(ok ? 'done' : 'failed');
    window.setTimeout(() => setZero('idle'), 2500);
  }, [zero]);

  const alt = snap.samples.length ? snap.samples[snap.samples.length - 1].alt : null;
  const yMax = niceMax(Math.max(snap.peak, snap.maxAlt, 20) * 1.12, 4);
  const apogee = snap.peak > 0 ? snap.peak : snap.maxAlt > 0 ? snap.maxAlt : null;

  const showStandby = !snap.localDemo && snap.packets === 0 && snap.source === 'none';
  const standbyTitle =
    snap.bridgeKind === 'gs' && snap.bridgeState === 'connected'
      ? 'Ground station connected — waiting for LoRa telemetry'
      : 'Waiting for the ground station';
  const standbyText =
    snap.bridgeKind === 'gs' && snap.bridgeState === 'connected'
      ? 'The bridge is linked to the ground station. Data appears the moment the flight computer broadcasts.'
      : 'Plug the XIAO ground station into USB and run dashboard.py --serial COM9 — or join the RocketGS Wi-Fi; the bridge retries and connects automatically.';

  const content = (
    <div
      className={
        fit.desktop
          ? 'flex h-full w-full flex-col overflow-hidden bg-black text-neutral-100'
          : 'flex min-h-screen w-full flex-col overflow-x-hidden bg-black text-neutral-100'
      }
    >
      <TopBar snap={snap} />

      {showStandby ? (
        <div className="mx-3 mt-3 flex shrink-0 items-center gap-3 rounded-xl border border-white/15 bg-white/[0.035] px-4 py-2.5">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-white/60" />
            <span className="relative inline-flex size-2 rounded-full bg-white" />
          </span>
          <div className="min-w-0">
            <div className="text-[12.5px] font-semibold text-white">{standbyTitle}</div>
            <div className="truncate text-[11px] text-neutral-500">{standbyText}</div>
          </div>
        </div>
      ) : null}

      <main className="grid min-h-0 flex-1 grid-cols-12 gap-3 p-3">
        {/* LEFT */}
        <section className="col-span-12 flex flex-col gap-3 console:col-span-3 console:min-h-0">
          <StateCard snap={snap} />
          <EventLog snap={snap} />
          <div className="flex shrink-0 items-center gap-2">
            {snap.localDemo ? (
              <Button size="sm" variant="outline" onClick={stopDemo} className="h-9 flex-1 border-white/25 bg-white text-black hover:bg-white/90 hover:text-black">
                <Square className="size-3.5" /> Stop demo
              </Button>
            ) : (
              <Button size="sm" onClick={startDemo} className="h-9 flex-1">
                <Play className="size-3.5" /> Demo flight
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={sendZero}
              disabled={zero === 'sending'}
              title="Calibrate the flight computer: gyro bias, resting up-vector, attitude trim (current pose = 0,0,0) and baro pad zero"
              className="h-9 border-white/15"
            >
              <Crosshair className="size-3.5" />
              {zero === 'sending' ? 'Calibrating…' : zero === 'done' ? 'Calibrated' : zero === 'failed' ? 'Failed' : 'Calibrate'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={downloadCsv}
              disabled={snap.packets === 0}
              title="Download CSV"
              className="h-9 border-white/15"
            >
              <Download className="size-3.5" />
            </Button>
            <Button size="sm" variant="ghost" onClick={clear} title="Clear" className="h-9 text-neutral-400 hover:text-white">
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        </section>

        {/* CENTER */}
        <section className="col-span-12 flex flex-col gap-3 console:col-span-6 console:min-h-0">
          <Card className="relative flex h-[330px] flex-col gap-0 overflow-hidden rounded-xl py-0 ring-white/10 console:h-auto console:min-h-0 console:flex-[1.08]">
            <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-2.5">
              <SectionLabel>Vehicle · 3D</SectionLabel>
              <span className="flex items-center gap-1.5 font-mono text-[10px] text-neutral-500">
                <CircleGauge className="size-3" /> THREE.JS · LIVE MODEL
              </span>
            </div>
            <div className="relative min-h-0 flex-1">
              <RocketView
                state={snap.state}
                altitude={alt}
                peak={apogee ?? 0}
                yMax={yMax}
                roll={attRoll}
                pitch={attPitch}
                yaw={attYaw}
              />
            </div>
          </Card>

          <Card className="flex h-[260px] flex-col gap-0 rounded-xl py-0 ring-white/10 console:h-auto console:min-h-0 console:flex-1">
            <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-2.5">
              <SectionLabel>Altitude profile</SectionLabel>
              <span className="flex items-center gap-3 font-mono text-[10px] text-neutral-500">
                <span className="hidden items-center gap-1.5 sm:flex">
                  <BarChart3 className="size-3" /> {snap.samples.length} SAMPLES
                </span>
                <span>RANGE 0 – {Math.round(yMax)} M</span>
              </span>
            </div>
            <div className="min-h-0 flex-1 px-1 py-1.5">
              <AltitudeChart samples={snap.samples} peak={snap.peak} maxAlt={snap.maxAlt} />
            </div>
          </Card>
        </section>

        {/* RIGHT */}
        <RightColumn snap={snap} />
      </main>

      <footer className="hidden shrink-0 items-center justify-between border-t border-white/10 px-4 py-1.5 text-[10px] text-neutral-600 console:flex">
        <span className="flex items-center gap-2 font-mono uppercase tracking-[0.14em]">
          <ShieldCheck className="size-3" /> DTech Rocketry · Launch Control
        </span>
        <span className="flex items-center gap-4 font-mono uppercase tracking-[0.14em]">
          <span className="flex items-center gap-1.5">
            <ArrowDownToLine className="size-3" /> LoRa 915 MHz · SF6 · 500 kHz · CR 4/5 · +22 dBm · 50 Hz
          </span>
          <span className="flex items-center gap-1.5">
            <Zap className="size-3" /> {snap.source === 'gs' ? 'Ground station → bridge → browser' : snap.localDemo ? 'Browser simulation' : 'No source'}
          </span>
        </span>
      </footer>
    </div>
  );

  if (!fit.desktop) return content;
  if (fit.fluid) return <div className="h-screen w-screen overflow-hidden bg-black">{content}</div>;
  return (
    <div className="h-screen w-screen overflow-hidden bg-black">
      <div
        style={{
          width: DESIGN_W,
          height: DESIGN_H,
          transform: `scale(${fit.scale})`,
          transformOrigin: 'top left',
          marginLeft: fit.ox,
          marginTop: fit.oy,
        }}
      >
        {content}
      </div>
    </div>
  );
}


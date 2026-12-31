import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DemoFlight,
  STALE_MS,
  STATE_NAMES,
  clampInt,
  normalizeTelemetry,
  type BridgeMessage,
  type StatusEvent,
  type TelemetryRecord,
} from '../lib/telemetry';

export interface Sample {
  t: number;
  alt: number;
}

export interface EventItem {
  id: number;
  t: number | null;
  text: string;
  kind: 'good' | 'warn' | 'bad' | '';
}

export interface CsvRow {
  uptime_s: number;
  flight_state: number;
  alt_m: number | null;
  peak_m: number | null;
  accel_g: number | null;
  vspeed_mps: number | null;
  battery_mv: number;
  vbus_mv: number;
  battery_percent: number | null;
}

export type SourceKind = 'none' | 'gs' | 'demo' | 'replay';

export interface DashboardSnapshot {
  source: SourceKind;
  bridgeKind: string;
  bridgeState: string;
  bridgeDetail: string;
  localDemo: boolean;
  state: number | null;
  stateSince: number | null;
  liftoffT: number | null;
  uptime: number | null;
  packets: number;
  rateHz: number | null;
  stale: boolean;
  rec: TelemetryRecord | null;
  samples: Sample[];
  maxAlt: number;
  peak: number;
  maxVel: number;
  maxAccel: number;
  minBatt: number | null;
  velEma: number | null;
  events: EventItem[];
  lastPacketWall: number;
  wallNow: number;
}

class Store {
  source: SourceKind = 'none';
  bridgeKind = '';
  bridgeState = 'connecting';
  bridgeDetail = '';
  localDemo = false;
  state: number | null = null;
  stateSince: number | null = null;
  liftoffT: number | null = null;
  uptime: number | null = null;
  packets = 0;
  firstWall: number | null = null;
  lastWall = 0;
  stale = false;
  rec: TelemetryRecord | null = null;
  samples: Sample[] = [];
  history: CsvRow[] = [];
  events: EventItem[] = [];
  eventSeq = 1;
  maxAlt = 0;
  peak = 0;
  maxVel = 0;
  maxAccel = 0;
  minBatt: number | null = null;
  velEma: number | null = null;
  lastAltSample: { t: number; alt: number } | null = null;
  demo: DemoFlight | null = null;
  demoTimer: number | null = null;
  lastStatusLogged = '';
  fileMode = false;
}

function logEvent(s: Store, text: string, kind: EventItem['kind'] = '', timeSec?: number | null): void {
  const t = timeSec === undefined ? s.uptime : timeSec;
  s.events.unshift({ id: s.eventSeq++, t: t ?? null, text, kind });
  if (s.events.length > 120) s.events.length = 120;
}

function resetFlight(s: Store, clearEvents: boolean): void {
  s.samples = [];
  s.history = [];
  s.packets = 0;
  s.firstWall = null;
  s.uptime = null;
  s.state = null;
  s.stateSince = null;
  s.liftoffT = null;
  s.peak = 0;
  s.maxAlt = 0;
  s.maxVel = 0;
  s.maxAccel = 0;
  s.minBatt = null;
  s.velEma = null;
  s.lastAltSample = null;
  s.stale = false;
  s.rec = null;
  if (clearEvents) s.events = [];
}

function computeRate(s: Store): number | null {
  if (s.history.length < 2) return null;
  const n = Math.min(s.history.length, 16);
  const first = s.history[s.history.length - n];
  const last = s.history[s.history.length - 1];
  const dt = last.uptime_s - first.uptime_s;
  // High-rate compact frames arrive at 50 Hz (16 frames = 0.3 s) while the
  // full ASCII frame is 2 Hz; accept anything from ~25 Hz up to one frame / minute.
  if (!(dt > 0.05) || dt > 60) return null;
  return (n - 1) / dt;
}

function buildSnapshot(s: Store): DashboardSnapshot {
  return {
    source: s.source,
    bridgeKind: s.bridgeKind,
    bridgeState: s.bridgeState,
    bridgeDetail: s.bridgeDetail,
    localDemo: s.localDemo,
    state: s.state,
    stateSince: s.stateSince,
    liftoffT: s.liftoffT,
    uptime: s.uptime,
    packets: s.packets,
    rateHz: computeRate(s),
    stale: s.stale,
    rec: s.rec,
    samples: s.samples,
    maxAlt: s.maxAlt,
    peak: s.peak,
    maxVel: s.maxVel,
    maxAccel: s.maxAccel,
    minBatt: s.minBatt,
    velEma: s.velEma,
    events: s.events.slice(0, 120),
    lastPacketWall: s.lastWall,
    wallNow: Date.now(),
  };
}

function handleRecord(s: Store, rec: TelemetryRecord): void {
  const now = Date.now();
  if (s.firstWall == null) s.firstWall = now;
  s.lastWall = now;
  s.packets++;
  if (s.stale) {
    s.stale = false;
    logEvent(s, 'Telemetry restored', 'good');
  }

  // Uptime / mission time: prefer the flight computer's own clock.
  let missionT: number;
  if (rec.uptime_s != null && Number.isFinite(rec.uptime_s)) {
    if (s.uptime != null && rec.uptime_s < s.uptime - 1.5) {
      logEvent(s, 'Flight computer restarted', 'warn', rec.uptime_s);
      resetFlight(s, false);
    }
    missionT = rec.uptime_s;
    s.uptime = rec.uptime_s;
  } else {
    missionT = (now - (s.firstWall ?? now)) / 1000;
    s.uptime = missionT;
  }

  const st = clampInt(rec.flight_state, 0, 5);
  if (s.state === null) {
    s.state = st;
    s.stateSince = missionT;
    logEvent(s, `Telemetry acquired · ${STATE_NAMES[st]}`, 'good', missionT);
  } else if (st !== s.state) {
    const prev = s.state;
    s.state = st;
    s.stateSince = missionT;
    const text =
      (
        {
          1: 'Armed',
          2: 'Liftoff · BURN',
          3: 'Burnout · COAST',
          4: 'Apogee detected · DESCENT',
          5: 'Touchdown · LANDED',
          0: 'Reset for next flight',
        } as Record<number, string>
      )[st] ?? `State → ${STATE_NAMES[st]}`;
    logEvent(s, text, st === 2 ? 'good' : '', missionT);
    if (st === 4 && s.maxAlt > 0) logEvent(s, `Apogee ≈ ${s.maxAlt.toFixed(1)} m`, 'good', missionT);
    if (prev === 2 && st === 3) logEvent(s, `Max vertical speed ≈ ${s.maxVel.toFixed(1)} m/s`, '', missionT);
  }

  // Mission clock: T+ 00:00 at liftoff (ARMED -> BURN); cleared on IDLE reset.
  if (st === 2 && s.liftoffT == null) {
    s.liftoffT = missionT;
    logEvent(s, 'Mission clock started (liftoff)', '', missionT);
  }
  if (st === 0) s.liftoffT = null;

  // Altitude-derived values
  if (rec.alt_m != null && Number.isFinite(rec.alt_m)) {
    const alt = Number(rec.alt_m);
    s.samples.push({ t: missionT, alt });
    if (s.samples.length > 7200) s.samples.splice(0, s.samples.length - 7200);
    s.maxAlt = Math.max(s.maxAlt, alt);
    if (rec.peak_m != null && Number.isFinite(rec.peak_m)) s.peak = Math.max(s.peak, Number(rec.peak_m));
    else s.peak = Math.max(s.peak, s.maxAlt);
    if (s.lastAltSample) {
      const dt = missionT - s.lastAltSample.t;
      // 50 Hz compact frames give dt ~ 0.02 s (uptime is rounded to 10 ms);
      // slower 2 Hz ASCII-only streams give dt ~ 0.5 s.
      if (dt > 0.008 && dt < 2.0) {
        const v = (alt - s.lastAltSample.alt) / dt;
        s.velEma = s.velEma == null ? v : s.velEma + 0.45 * (v - s.velEma);
        s.maxVel = Math.max(s.maxVel, Math.abs(s.velEma));
      }
    }
    s.lastAltSample = { t: missionT, alt };
  }
  if (rec.accel_g != null && Number.isFinite(rec.accel_g)) {
    s.maxAccel = Math.max(s.maxAccel, Math.abs(rec.accel_g));
  }
  if (rec.battery_mv > 100) {
    const v = rec.battery_mv / 1000;
    if (v > 2.5 && v < 5.5) s.minBatt = s.minBatt == null ? v : Math.min(s.minBatt, v);
  }

  s.history.push({
    uptime_s: missionT,
    flight_state: st,
    alt_m: rec.alt_m,
    peak_m: rec.peak_m,
    accel_g: rec.accel_g,
    vspeed_mps: s.velEma,
    battery_mv: rec.battery_mv,
    vbus_mv: rec.vbus_mv,
    battery_percent: rec.battery_percent,
  });
  if (s.history.length > 20000) s.history.splice(0, s.history.length - 20000);

  s.rec = rec;
}

function onBridgeStatus(s: Store, msg: StatusEvent): void {
  if (msg.source) s.bridgeKind = msg.source;
  s.bridgeState = msg.state;
  s.bridgeDetail = msg.detail || '';
  if (!s.localDemo) {
    if (msg.state === 'connected') {
      s.source = msg.source === 'demo' ? 'demo' : msg.source === 'replay' ? 'replay' : 'gs';
    } else if (msg.state === 'finished') {
      s.source = 'replay';
    } else {
      s.source = 'none';
    }
  }
  const key = `${msg.source}|${msg.state}|${msg.detail}`;
  if (
    key !== s.lastStatusLogged &&
    (msg.state === 'connected' || msg.state === 'disconnected' || msg.state === 'finished')
  ) {
    s.lastStatusLogged = key;
    logEvent(
      s,
      msg.detail || msg.state,
      msg.state === 'connected' ? 'good' : msg.state === 'disconnected' ? 'warn' : '',
      s.uptime,
    );
  }
}

export function useDashboard() {
  const storeRef = useRef<Store | null>(null);
  if (storeRef.current === null) storeRef.current = new Store();
  const s = storeRef.current;
  const [snap, setSnap] = useState<DashboardSnapshot>(() => buildSnapshot(s));
  const lastPubRef = useRef(0);
  const pubTimerRef = useRef<number | null>(null);
  const publishNow = useCallback(() => {
    lastPubRef.current = performance.now();
    setSnap(buildSnapshot(storeRef.current!));
  }, []);
  // Coalesce bursts: the LoRa link now delivers compact frames at 50 Hz. All of
  // them update the store (samples/history/CSV), but React re-renders at most
  // ~16 Hz (60 ms) so the 3D view and charts stay smooth.
  const publish = useCallback(() => {
    const since = performance.now() - lastPubRef.current;
    const wait = 60 - since;
    if (wait <= 0) {
      if (pubTimerRef.current != null) {
        window.clearTimeout(pubTimerRef.current);
        pubTimerRef.current = null;
      }
      publishNow();
    } else if (pubTimerRef.current == null) {
      pubTimerRef.current = window.setTimeout(() => {
        pubTimerRef.current = null;
        publishNow();
      }, wait);
    }
  }, [publishNow]);

  const stopDemoInternal = useCallback(() => {
    const st = storeRef.current!;
    if (st.demoTimer != null) {
      window.clearInterval(st.demoTimer);
      st.demoTimer = null;
    }
    st.localDemo = false;
    st.demo = null;
  }, []);

  const startDemo = useCallback(() => {
    const st = storeRef.current!;
    if (st.localDemo) return;
    st.localDemo = true;
    st.demo = new DemoFlight();
    resetFlight(st, false);
    st.source = 'demo';
    logEvent(st, 'Demo flight started', 'good', 0);
    st.demoTimer = window.setInterval(() => {
      const cur = storeRef.current!;
      if (!cur.localDemo || !cur.demo) return;
      handleRecord(cur, cur.demo.step(0.1));
      publish();
    }, 100);
    publish();
  }, [publish]);

  const stopDemo = useCallback(() => {
    const st = storeRef.current!;
    if (!st.localDemo) return;
    stopDemoInternal();
    logEvent(st, 'Demo flight stopped', '', st.uptime);
    if (st.fileMode) st.source = 'none';
    else if (st.bridgeState === 'connected') st.source = st.bridgeKind === 'replay' ? 'replay' : st.bridgeKind === 'demo' ? 'demo' : 'gs';
    else st.source = 'none';
    publish();
  }, [publish, stopDemoInternal]);

  const clear = useCallback(() => {
    const st = storeRef.current!;
    resetFlight(st, true);
    if (st.localDemo && st.demo) st.demo.reset();
    publish();
  }, [publish]);

  const downloadCsv = useCallback(() => {
    const st = storeRef.current!;
    if (!st.history.length) return;
    const head =
      'uptime_s,flight_state,state,alt_m,peak_m,accel_g,vspeed_mps,battery_mv,vbus_mv,battery_percent\n';
    const rows = st.history
      .map((r) =>
        [
          r.uptime_s.toFixed(2),
          r.flight_state,
          STATE_NAMES[r.flight_state] ?? '',
          r.alt_m == null ? '' : r.alt_m.toFixed(2),
          r.peak_m == null ? '' : r.peak_m.toFixed(2),
          r.accel_g == null ? '' : r.accel_g.toFixed(3),
          r.vspeed_mps == null ? '' : r.vspeed_mps.toFixed(2),
          r.battery_mv,
          r.vbus_mv,
          r.battery_percent == null ? '' : r.battery_percent,
        ].join(','),
      )
      .join('\n');
    const blob = new Blob([head + rows + '\n'], { type: 'text/csv' });
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = URL.createObjectURL(blob);
    a.download = `launch-dashboard-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, []);

  // Bridge (SSE) connection
  useEffect(() => {
    const st = storeRef.current!;
    if (!/^https?:$/.test(window.location.protocol)) {
      st.fileMode = true;
      st.bridgeKind = 'none';
      st.bridgeState = 'disconnected';
      st.bridgeDetail = 'standalone preview';
      st.source = 'none';
      setSnap(buildSnapshot(st));
      if (/demo/i.test(window.location.hash)) startDemo();
      return;
    }
    let es: EventSource | null = null;
    try {
      es = new EventSource('events');
    } catch {
      st.bridgeState = 'disconnected';
      st.bridgeDetail = 'cannot reach bridge';
      setSnap(buildSnapshot(st));
      return;
    }
    es.onmessage = (ev: MessageEvent<string>) => {
      const cur = storeRef.current!;
      let msg: BridgeMessage;
      try {
        msg = JSON.parse(ev.data) as BridgeMessage;
      } catch {
        return;
      }
      if (msg.type === 'status') {
        onBridgeStatus(cur, msg);
        publish();
      } else if (msg.type === 'telemetry') {
        if (cur.localDemo) return;
        handleRecord(cur, normalizeTelemetry(msg));
        publish();
      }
    };
    es.onerror = () => {
      const cur = storeRef.current!;
      if (cur.localDemo) return;
      cur.bridgeState = 'connecting';
      cur.bridgeDetail = 'bridge connection lost — retrying…';
      publish();
    };
    if (/demo/i.test(window.location.hash)) startDemo();
    return () => {
      es?.close();
    };
  }, [publish, startDemo]);

  // Stale detection + link-age refresh (2 Hz)
  useEffect(() => {
    const id = window.setInterval(() => {
      const st = storeRef.current!;
      const live = st.packets > 0 && (st.source === 'gs' || st.source === 'replay' || st.localDemo);
      if (live && Date.now() - st.lastWall > STALE_MS && !st.stale) {
        st.stale = true;
        logEvent(st, `Telemetry stale — no packet for ${STALE_MS / 1000} s`, 'warn');
      }
      publish();
    }, 500);
    return () => window.clearInterval(id);
  }, [publish]);

  useEffect(() => () => stopDemoInternal(), [stopDemoInternal]);

  return { snap, startDemo, stopDemo, clear, downloadCsv };
}

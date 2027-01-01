import { useEffect, useState } from 'react';
import { Session } from '../lib/session';
import { DemoFlight, normalizeTelemetry } from '../lib/telemetry';

export function useDashboard() {
  const [bridge, setBridge] = useState(() => new Session());
  const [demo, setDemo] = useState(() => (location.hash === '#demo' ? new Session() : null));
  const [recording, setRecording] = useState<boolean | null>(null);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 60);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (!demo) return;
    const flight = new DemoFlight();
    demo.setStatus('demo', 'connected', 'Local simulation');
    const id = setInterval(() => demo.append(flight.step(0.02), Date.now()), 20);
    return () => clearInterval(id);
  }, [demo]);
  useEffect(() => {
    if (location.protocol === 'file:') {
      bridge.setStatus('gs', 'offline', 'Offline');
      return;
    }
    const stream = new EventSource('events');
    stream.onerror = () => bridge.setStatus(bridge.source, 'disconnected', 'Retrying bridge connection');
    stream.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.overrun) bridge.noteOverrun();
        if (msg.type === 'status') {
          bridge.setStatus(msg.source, msg.state, msg.detail);
        } else if (msg.type === 'telemetry' && !msg.cached) {
          const r = normalizeTelemetry(msg);
          if (r.flight_state == null) {
            bridge.noteInvalid();
            return;
          }
          bridge.append(r, Date.now());
        }
      } catch {
        bridge.noteInvalid();
      }
    };
    let disposed = false;
    async function health() {
      try {
        const h = await (
          await fetch('healthz', { cache: 'no-store', signal: AbortSignal.timeout(3000) })
        ).json();
        if (!disposed) setRecording(h.recording ?? null);
      } catch {
        if (!disposed) setRecording(null);
      }
    }
    void health();
    const timer = setInterval(health, 5000);
    return () => {
      disposed = true;
      stream.close();
      clearInterval(timer);
    };
  }, [bridge]);
  return {
    bridge,
    now,
    demo,
    recording,
    toggleDemo: () => setDemo(demo ? null : new Session()),
    clear: () => {
      if (demo) setDemo(new Session());
      else setBridge(new Session());
    },
  };
}

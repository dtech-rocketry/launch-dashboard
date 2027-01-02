import { History } from './components/Operations';
import { brakeAngle, type BrakeScale } from './lib/brakes';
import { Calibration } from './components/Calibration';
import { useEffect, useEffectEvent, useRef, useState, useCallback } from 'react';
import {
  Sun,
  Moon,
  Maximize,
  Download,
  FolderOpen,
  Activity,
  ChevronLeft,
  ChevronRight,
  Play,
  Pause,
  Settings2,
  X,
} from 'lucide-react';
import { useDashboard } from './hooks/use-dashboard';
import { STATE_NAMES } from './lib/telemetry';
import { csv, link, lookup, parseCsv, type Session } from './lib/session';
import { Profile } from './components/AltitudeChart';
import { clock } from './lib/clock';
import { Station } from './components/Station';
import { Metrics, Systems } from './components/Instruments';

export default function App() {
  const { bridge, now, demo, recording, archive, route, calibrationBlock, toggleDemo, clear } =
    useDashboard();
  const [file, setFile] = useState<Session | null>(null);
  const [reference, setReference] = useState<Session | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [windowSec, zoom] = useState(10);
  const [layout, setLayout] = useState(() => localStorage.getItem('darc.layout') || 'Orbital');
  const [dock, setDock] = useState(() => localStorage.getItem('darc.dock') || 'Right');
  const [split, setSplit] = useState(() => Number(localStorage.getItem('darc.split')) || 66);
  const [scale, setScale] = useState<BrakeScale | null>(null);
  const [feet, units] = useState(() => localStorage.getItem('darc.feet') === '1');
  const [day, theme] = useState(false);

  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const compare = useRef(false);
  const session = file ?? demo ?? bridge;
  const { rows, source, events } = session;
  const latest = rows.at(-1);
  const index =
    cursor == null ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, cursor - session.dropped));
  const r = rows[index],
    state = r?.flight_state;
  const time = r?.time ?? 0,
    duration = latest?.time ?? 0;
  const span = windowSec || Math.max(1, duration - (rows[0]?.time ?? 0), reference?.rows.at(-1)?.time ?? 0);
  const start = Math.max(
    rows[0]?.time ?? 0,
    Math.min(duration - span, cursor == null ? duration : time - span / 2),
  );
  const end = start + span;
  const status = link(session.status, session.last, now);
  const reviewing = cursor != null || !!file;
  const disconnected = !reviewing && status !== 'receiving' && status !== 'finished';
  const live = source === 'gs' && !reviewing && status === 'receiving';
  const seek = useCallback(
    (i: number) => {
      setPlaying(false);
      setCursor(i + session.dropped);
    },
    [session],
  );
  function follow() {
    setPlaying(false);
    setCursor(null);
    setFile(null);
    setReference(null);
  }
  function open(isComparison: boolean) {
    compare.current = isComparison;
    picker.current?.click();
  }
  async function read(f: File) {
    try {
      const s = parseCsv(await f.text());
      s.detail = f.name;
      if (compare.current) setReference(s);
      else {
        setPlaying(false);
        setReference(null);
        setFile(s);
        setCursor(0);
        zoom(0);
      }
    } catch (e) {
      alert(String(e));
    }
  }
  function download(visible: boolean) {
    const slice = visible ? rows.filter((x) => x.time >= start && x.time <= end) : rows;
    const url = URL.createObjectURL(new Blob([csv(slice)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'darc-' + source + '-' + Date.now() + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  const playStart = useEffectEvent(() => cursor);
  useEffect(() => {
    if (!playing) return;
    const list = session.rows;
    const at = list[Math.max(0, (playStart() ?? session.dropped) - session.dropped)]?.time ?? 0;
    const origin = performance.now();
    const id = setInterval(() => {
      const t = at + ((performance.now() - origin) * speed) / 1000;
      setCursor(lookup(list, t) + session.dropped);
      if (t >= (list.at(-1)?.time ?? 0)) setPlaying(false);
    }, 40);
    return () => clearInterval(id);
  }, [playing, speed, session]);
  useEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      if (
        document.querySelector('dialog[open]') ||
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.key === 'Escape') follow();
      if (rows.length && !(e.target instanceof HTMLButtonElement)) {
        if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          seek(e.key === 'Home' ? 0 : rows.length - 1);
        }
        if (e.key === ' ') {
          e.preventDefault();
          if (cursor == null) seek(0);
          setPlaying((v) => !v);
        }
        if (e.key.toLowerCase() === 'b') session.mark(index, 'Bookmark');
      }
      if (rows.length && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const direction = e.key === 'ArrowRight' ? 1 : -1;
        seek(Math.min(rows.length - 1, Math.max(0, index + direction * (e.shiftKey ? 50 : 1))));
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [index, rows, seek, session, cursor]);
  const mode =
    source === 'demo' || r?.simulated
      ? 'Simulation'
      : source === 'replay'
        ? 'Replay'
        : live
          ? 'Live'
          : 'Ground station';
  return (
    <main data-layout={layout} data-dock={dock} className={day ? 'day' : ''}>
      <header>
        <span className="grow" />
        <select
          aria-label="Workspace"
          value={layout}
          onChange={(e) => {
            setLayout(e.target.value);
            localStorage.setItem('darc.layout', e.target.value);
          }}
        >
          {['Orbital', 'Instrument', 'Terminal'].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <span className="utc">{new Date(now).toISOString().slice(11, 19)} UTC</span>
        <Calibration route={route} bridge={bridge} live={live} block={calibrationBlock} />
        {!file && (
          <button
            onClick={() => {
              follow();
              toggleDemo();
            }}
          >
            {demo ? 'Exit demo' : 'Demo flight'}
          </button>
        )}
        <button onClick={() => open(false)}>
          <FolderOpen />
          Open CSV
        </button>
        <input
          hidden
          ref={picker}
          type="file"
          accept=".csv"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void read(f);
            e.target.value = '';
          }}
        />
        <button title="Toggle daylight" onClick={() => theme(!day)}>
          {day ? <Moon /> : <Sun />}
        </button>
        <button
          title="Fullscreen"
          onClick={() =>
            document.fullscreenElement
              ? void document.exitFullscreen()
              : void document.documentElement.requestFullscreen()
          }
        >
          <Maximize />
        </button>
        <button title="Session tools" onClick={() => dialog.current?.showModal()}>
          <Settings2 />
        </button>
      </header>
      {(reviewing ||
        disconnected ||
        session.dropped > 0 ||
        session.invalid > 0 ||
        session.overruns > 0 ||
        demo) && (
        <aside role="status">
          {reviewing
            ? 'REVIEW · ' + (file?.detail ?? 'Historical frame')
            : disconnected
              ? status.toUpperCase() + (r ? ' · LAST KNOWN VALUES' : '')
              : demo
                ? 'LOCAL SIMULATION'
                : 'DATA WARNING'}
          {session.dropped > 0 && ' · ' + session.dropped + ' earlier frames trimmed'}
          {session.invalid > 0 && ' · ' + session.invalid + ' invalid packets'}
          {session.overruns > 0 && ' · ' + session.overruns + ' bridge queue overruns'}
          {(reviewing || demo) &&
            ' · Bridge ' + bridge.source + ' / ' + link(bridge.status, bridge.last, now)}
          {reviewing && <button onClick={follow}>Return to feed</button>}
        </aside>
      )}
      <Metrics r={r} feet={feet} />
      <div
        className="workspace"
        style={{ '--chart': split + 'fr', '--craft': 100 - split + 'fr' } as React.CSSProperties}
      >
        <Station
          reference={reference}
          brake={brakeAngle((r?.sensor_age_ms ?? 0) > 1000 ? null : r?.enc_count, scale)}
          session={session}
          index={index}
          day={day}
          status={reviewing ? 'Review' : status}
          seek={seek}
        />
        <section className="plots">
          <h2>
            <Activity />
            Flight profile
            <span className="grow" />
            {[10, 30, 120, 0].map((v) => (
              <button aria-pressed={windowSec === v} key={v} onClick={() => zoom(v)}>
                {v ? v + 's' : 'All'}
              </button>
            ))}
          </h2>
          {reference && (
            <button className="warn" onClick={() => setReference(null)}>
              Dashed · {reference.detail} · aligned by burn when available ×
            </button>
          )}
          <div className="canvas">
            <Profile
              day={day}
              session={session}
              reference={reference}
              start={start}
              end={end}
              index={index}
              seek={seek}
            />
          </div>
          <div className="transport">
            <button
              disabled={!r}
              title="Previous event"
              onClick={() => seek(events.findLast((i) => i < index) ?? 0)}
            >
              <ChevronLeft />
            </button>
            <button
              disabled={!r}
              title="Play or pause"
              onClick={() => {
                if (!playing && index === rows.length - 1) seek(0);
                setPlaying(!playing);
              }}
            >
              {playing ? <Pause /> : <Play />}
            </button>
            <button
              disabled={!r}
              title="Next event"
              onClick={() => seek(events.find((i) => i > index) ?? rows.length - 1)}
            >
              <ChevronRight />
            </button>
            <select aria-label="Replay speed" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
              {[0.25, 0.5, 1, 2, 4, 10].map((v) => (
                <option key={v} value={v}>
                  {v}×
                </option>
              ))}
            </select>
            <input
              aria-label="Review frame"
              type="range"
              min="0"
              max={Math.max(0, rows.length - 1)}
              value={Math.max(0, index)}
              disabled={!r}
              onChange={(e) => seek(+e.target.value)}
            />
            <b>{clock(time)}</b>
          </div>
        </section>
        <Systems session={session} index={index} status={reviewing ? 'Review' : status} seek={seek} />
      </div>
      <footer>
        <Activity />
        <b>{state != null ? clock(time) + ' · ' + STATE_NAMES[state] : 'Awaiting telemetry'}</b>
        <span className="grow" />
        <b aria-label="Telemetry source">{mode}</b>
        <span>{rows.length} frames</span>
        {!reviewing && session.last != null && <span>Age {((now - session.last) / 1000).toFixed(1)} s</span>}
        <span>
          {file
            ? 'CSV replay'
            : demo
              ? 'Local demo'
              : archive && !['active', 'ready', 'off'].includes(archive)
                ? 'Archive error'
                : archive === 'active'
                  ? 'Archiving flight'
                  : archive === 'ready' && !recording && !r?.simulated
                    ? 'Archive ready'
                    : recording
                      ? '● Recording'
                      : recording === false
                        ? 'Bridge not recording'
                        : 'Recording unknown'}
        </span>
        <button disabled={!r} title="Download retained CSV" onClick={() => download(false)}>
          <Download />
          CSV
        </button>
      </footer>
      <dialog ref={dialog}>
        <h2>
          Session tools
          <button title="Close" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </h2>
        <p>{session.detail}</p>
        <label className="setting">
          Header units
          <select
            value={feet ? 'ft' : 'm'}
            onChange={(e) => {
              units(e.target.value === 'ft');
              localStorage.setItem('darc.feet', e.target.value === 'ft' ? '1' : '0');
            }}
          >
            <option value="m">Metres</option>
            <option value="ft">Feet</option>
          </select>
        </label>
        <button
          onClick={() => {
            const a = document.createElement('a');
            const canvas = document.querySelector<HTMLCanvasElement>('canvas.profile');
            if (canvas) {
              a.href = canvas.toDataURL();
              a.download = 'profile.png';
              a.click();
            }
          }}
        >
          Save plot PNG
        </button>
        <History
          open={(f, comparison) => {
            compare.current = comparison;
            dialog.current?.close();
            void read(f);
          }}
        />
        <details>
          <summary>Airbrake encoder mapping</summary>
          <p>
            Enter measured linkage endpoints for this session. Optionally add measured intermediate positions
            in travel order. Recheck after an encoder reset. This never drives the motor.
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              const next = {
                points: String(values.get('points') || '')
                  .split(';')
                  .filter((v) => v.trim())
                  .map((v) => {
                    const pair = v.split(',');
                    return pair.length === 2 && pair.every((x) => x.trim()) ? pair.map(Number) : [NaN, NaN];
                  }),
                closed: Number(values.get('closed')),
                open: Number(values.get('open')),
                degrees: Number(values.get('angle')),
              };
              if (brakeAngle(next.closed, next) == null) {
                alert('Check both count endpoints and the open angle.');
                return;
              }
              setScale(next);
            }}
          >
            <label className="setting">
              Closed count
              <input name="closed" required type="number" />
            </label>
            <label className="setting">
              Open count
              <input name="open" required type="number" />
            </label>
            <label className="setting">
              Open angle (deg)
              <input name="angle" step="any" min="0.1" max="90" required type="number" />
            </label>
            <label className="setting">
              Intermediate counts, degrees
              <input name="points" placeholder="40,12; 80,34" />
            </label>
            <button>Apply mapping</button>
            <button type="button" onClick={() => setScale(null)}>
              Remove mapping
            </button>
          </form>
          <p>
            {scale
              ? 'Active / ' + scale.closed + ' to ' + scale.open + ' ct / ' + scale.degrees + ' deg'
              : 'Unmapped / closed reference pose'}
          </p>
        </details>
        <label className="setting">
          Systems dock
          <select
            value={dock}
            onChange={(e) => {
              setDock(e.target.value);
              localStorage.setItem('darc.dock', e.target.value);
            }}
          >
            <option>Left</option>
            <option>Right</option>
          </select>
        </label>
        {layout === 'Terminal' && (
          <label className="setting">
            Plot width
            <input
              type="range"
              min="35"
              max="78"
              value={split}
              onChange={(e) => {
                setSplit(+e.target.value);
                localStorage.setItem('darc.split', e.target.value);
              }}
            />
          </label>
        )}
        <p>Arrow keys step through frames. Hold Shift for 50 frames. Escape returns to the feed.</p>
        <p>
          Browser history retains up to 200,000 frames. Use bridge --record for the full flight. Window export
          uses the visible time range.
        </p>
        <button disabled={!r} onClick={() => download(true)}>
          Export window
        </button>
        <button
          disabled={!r}
          onClick={() => {
            dialog.current?.close();
            open(true);
          }}
        >
          Compare CSV
        </button>
        <button
          disabled={!!file}
          onClick={() => {
            if (confirm('Discard retained browser frames and restart the view?')) {
              follow();
              clear();
              dialog.current?.close();
            }
          }}
        >
          Clear history
        </button>
      </dialog>
    </main>
  );
}

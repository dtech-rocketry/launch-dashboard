import { lookup, type Session } from '../lib/session';
import { Timeline } from './Timeline';
import { Operations } from './Operations';
import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { LandingMap, LinkView, Reports, type ViewProps } from './Recovery';
import { Vehicle, Systems, Metrics } from './Instruments';
import { clock } from '../lib/clock';

const views = [
  'Vehicle',
  'Landing map',
  'Packet loss',
  'Reports',
  'Diagnostics',
  'Preflight',
  'Spectator',
  'Inspector',
  'Events',
  'Compare poses',
] as const;
type View = (typeof views)[number];
interface Props extends ViewProps {
  reference: Session | null;
  brake: number | null;
  status: string;
  day: boolean;
  seek: (i: number) => void;
}
export function Station(props: Props) {
  const { session, index, status, day, seek } = props;
  const r = session.rows[index];
  const [view, setView] = useState<View>(
    () => views.find((v) => v === localStorage.getItem('darc.view')) ?? 'Vehicle',
  );
  const palette = useRef<HTMLDialogElement>(null);
  const [term, filter] = useState('');
  const choices = views.filter((v) => v.toLowerCase().includes(term.toLowerCase()));
  useEffect(() => {
    localStorage.setItem('darc.view', view);
  }, [view]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'k' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        filter('');
        palette.current?.showModal();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [windows, setWindows] = useState<{ view: View; win: Window; body: HTMLElement }[]>([]);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const cleanup = () => windows.forEach((w) => w.win.close());
    const timer = setInterval(() => {
      if (windows.some((w) => w.win.closed)) setWindows(windows.filter((w) => !w.win.closed));
    }, 500);
    window.addEventListener('pagehide', cleanup);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', cleanup);
    };
  }, [windows]);
  function detach() {
    const prior = windows.find((w) => w.view === view && !w.win.closed);
    if (prior) {
      prior.win.focus();
      return;
    }
    const preset = localStorage.getItem('darc.monitor.' + view);
    const win = window.open(
      '',
      '_blank',
      'popup,' +
        (preset && /^width=\d+,height=\d+,left=-?\d+,top=-?\d+$/.test(preset)
          ? preset
          : 'width=980,height=820'),
    );
    setBlocked(!win);
    if (!win) return;
    win.document.title = 'D.ARC · ' + view;
    document
      .querySelectorAll('link[rel=stylesheet],style')
      .forEach((n) => win.document.head.append(n.cloneNode(true)));
    setWindows([...windows.filter((w) => !w.win.closed), { view, win, body: win.document.body }]);
  }
  function render(v: View) {
    switch (v) {
      case 'Events':
        return <Timeline session={session} index={index} seek={seek} />;
      case 'Compare poses': {
        const ref = props.reference?.rows;
        if (!r || !ref?.length)
          return <div className="blank">Load a second recording with Compare CSV in Session tools.</div>;
        const other = ref.at(-1)?.burn;
        const at = r.time - (other != null && r.burn != null ? r.burn - other : 0);
        const match = ref[lookup(ref, at)];
        return (
          <div className="posePair">
            <div>
              <small>Primary / {clock(r.time)}</small>
              <Vehicle r={r} angle={props.brake} stale={status !== 'receiving' && status !== 'Review'} />
            </div>
            <div>
              <small>Comparison / {clock(at)}</small>
              {at >= 0 && at <= ref[ref.length - 1].time && Math.abs(at - match.time) <= 0.5 ? (
                <Vehicle r={match} angle={null} stale={false} />
              ) : (
                <p>No matching sample</p>
              )}
            </div>
          </div>
        );
      }
      case 'Vehicle':
        return (
          <Vehicle
            key={session.source}
            r={r}
            angle={props.brake}
            stale={status !== 'receiving' && status !== 'Review'}
          />
        );
      case 'Landing map':
        return <LandingMap {...props} />;
      case 'Packet loss':
        return <LinkView {...props} />;
      case 'Reports':
        return <Reports {...props} />;
      case 'Preflight':
      case 'Spectator':
      case 'Inspector':
        return <Operations view={v} session={session} index={index} status={status} />;
      case 'Diagnostics':
        return <Systems session={session} index={index} status={status} seek={seek} />;
    }
  }
  const ready = session.reports.some((report) => report.end <= (r?.time ?? -1));
  return (
    <section className="station">
      <dialog ref={palette} className="palette" onClose={() => filter('')}>
        <input
          autoFocus
          aria-label="Find workspace"
          placeholder="Find a workspace"
          value={term}
          onChange={(e) => filter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && choices.length) {
              setView(choices[0]);
              palette.current?.close();
            }
          }}
        />
        {choices.map((v) => (
          <button
            key={v}
            onClick={() => {
              setView(v);
              palette.current?.close();
            }}
          >
            {v}
          </button>
        ))}
        <button onClick={() => palette.current?.close()}>Cancel</button>
      </dialog>
      <div className="stationHead">
        <select aria-label="Center view" value={view} onChange={(e) => setView(e.target.value as View)}>
          {views.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <button title="Find workspace" onClick={() => palette.current?.showModal()}>
          Ctrl K
        </button>
        <span className="grow" />
        {ready && view !== 'Reports' && <button onClick={() => setView('Reports')}>Report ready</button>}
        <button title="Open this view on another monitor" onClick={detach}>
          Pop out ↗
        </button>
      </div>
      {blocked && <p role="alert">Allow pop-ups for this dashboard to open a monitor.</p>}
      {render(view)}
      {windows.map((w) =>
        createPortal(
          <main className={'monitor ' + (day ? 'day' : '')}>
            <header>
              <b>{w.view}</b>
              <span className="grow" />
              {session.source === 'demo' || r?.simulated
                ? 'Simulation'
                : session.source === 'replay'
                  ? 'Replay'
                  : 'Ground station'}{' '}
              · {status} · {clock(r?.time ?? 0)}
              <button
                onClick={() =>
                  localStorage.setItem(
                    'darc.monitor.' + w.view,
                    'width=' +
                      w.win.innerWidth +
                      ',height=' +
                      w.win.innerHeight +
                      ',left=' +
                      w.win.screenX +
                      ',top=' +
                      w.win.screenY,
                  )
                }
              >
                Save position
              </button>
              <button onClick={() => void w.win.document.documentElement.requestFullscreen()}>
                Fullscreen
              </button>
            </header>
            {w.view !== 'Spectator' && <Metrics r={r} />}
            {render(w.view)}
          </main>,
          w.body,
          w.view,
        ),
      )}
    </section>
  );
}

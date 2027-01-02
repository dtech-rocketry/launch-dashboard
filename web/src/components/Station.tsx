import { Operations } from './Operations';
import { useEffect, useState } from 'react';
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
] as const;
type View = (typeof views)[number];
interface Props extends ViewProps {
  brake: number | null;
  status: string;
  day: boolean;
  seek: (i: number) => void;
}
export function Station(props: Props) {
  const { session, index, status, day, seek } = props;
  const r = session.rows[index];
  const [view, setView] = useState<View>('Vehicle');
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
    const win = window.open('', '_blank', 'popup,width=980,height=820');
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
      <div className="stationHead">
        <select aria-label="Center view" value={view} onChange={(e) => setView(e.target.value as View)}>
          {views.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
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

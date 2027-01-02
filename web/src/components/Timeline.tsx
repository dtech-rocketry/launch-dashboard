import { useState } from 'react';
import type { Session } from '../lib/session';
import { clock } from '../lib/clock';

export function Timeline({
  session,
  index,
  seek,
}: {
  session: Session;
  index: number;
  seek: (i: number) => void;
}) {
  const [filter, set] = useState('');
  const [note, edit] = useState('');
  const [, refresh] = useState(0);
  const items = session.timeline.filter(
    (item) => item.at >= session.dropped && item.text.toLowerCase().includes(filter.toLowerCase()),
  );
  const [page, move] = useState(0);
  const current = Math.min(page, Math.max(0, Math.ceil(items.length / 100) - 1));
  return (
    <div className="analysis">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (index >= 0 && note.trim()) {
            session.mark(index, 'Note / ' + note.trim());
            edit('');
            refresh((v) => v + 1);
          }
        }}
      >
        <input
          placeholder="Annotate selected frame"
          aria-label="Annotation"
          maxLength={240}
          value={note}
          onChange={(e) => edit(e.target.value)}
        />
        <button disabled={index < 0 || !note.trim()}>Bookmark</button>
      </form>
      <div className="row">
        <input
          placeholder="Search events"
          aria-label="Search events"
          value={filter}
          onChange={(e) => {
            set(e.target.value);
            move(0);
          }}
        />
        <button
          onClick={() => {
            const a = document.createElement('a');
            a.download = 'timeline.json';
            a.href = URL.createObjectURL(new Blob([JSON.stringify(session.timeline, null, 2)]));
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          }}
        >
          Export JSON
        </button>
      </div>
      <p>{items.length} events · annotations stay in this session until exported</p>
      {items
        .slice()
        .reverse()
        .slice(current * 100, current * 100 + 100)
        .map(({ at, text }, i) => (
          <button className="eventLine" key={i} onClick={() => seek(at - session.dropped)}>
            <time>{clock(session.rows[at - session.dropped].time)}</time>
            {text}
          </button>
        ))}
      <button disabled={!current} onClick={() => move(current - 1)}>
        Newer
      </button>
      <button disabled={(current + 1) * 100 >= items.length} onClick={() => move(current + 1)}>
        Older
      </button>
    </div>
  );
}

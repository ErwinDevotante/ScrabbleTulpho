import React from 'react';

export function describeEntry(h) {
  switch (h.type) {
    case 'play': return <><b>{h.words?.find((w) => w.isMain)?.word}</b>{h.words?.length > 1 && <span className="muted"> +{h.words.length - 1}</span>} <span className="muted text-xs">{h.coord}</span>{h.bingo && <span className="accent"> all 7</span>}{h.bonus ? <span className="good"> +{h.bonus}</span> : null}</>;
    case 'exchange': return <span className="muted">exchanged {h.count}</span>;
    case 'pass': return <span className="muted">passed</span>;
    case 'skip': return <span className="muted">turn skipped by host</span>;
    case 'timeout': return <span className="muted">ran out of time</span>;
    case 'lostTurn': return <span className="muted">lost a turn (failed challenge)</span>;
    case 'challenged': return <span className="bad">challenged off: {h.words?.filter((w) => !w.valid).map((w) => w.word).join(', ')}</span>;
    case 'kick': return <span className="muted">left the game</span>;
    default: return h.type;
  }
}

/** Word history, newest first. Clicking a play selects it (highlights it on the board + shows its entry). */
export default function HistoryList({ history = [], onSelect, selectedI, latestI, className = '' }) {
  if (!history.length) return <div className="muted text-sm px-2 py-3">Plays will be listed here.</div>;
  return (
    <ol className={`${className}`} aria-label="Word history">
      {[...history].reverse().map((h) => {
        const clickable = h.type === 'play' && h.words?.some((w) => w.cells?.length);
        const sel = selectedI === h.i;
        const Tag = clickable ? 'button' : 'div';
        return (
          <li key={`${h.i}-${h.ts}`}>
            <Tag
              className={`w-full text-left rounded-md px-2 py-1 ${clickable ? 'hover:bg-white/10 cursor-pointer' : ''} ${sel ? 'bg-white/10 ' : ''}`}
              onClick={clickable ? () => onSelect?.(h) : undefined}
              aria-pressed={clickable ? sel : undefined}
              title={clickable ? 'Show on board and look up' : undefined}
            >
              <span className="flex justify-between gap-2">
                <span className="truncate"><span className="muted">{h.name}</span> {describeEntry(h)}{h.i === latestI && <span className="accent text-xs"> latest</span>}</span>
                <span className="font-bold tabular-nums">{h.score ? `+${h.score + (h.bonus || 0)}` : ''}</span>
              </span>
            </Tag>
          </li>
        );
      })}
    </ol>
  );
}

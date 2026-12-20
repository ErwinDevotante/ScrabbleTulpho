import React from 'react';

export function describeEntry(h) {
  switch (h.type) {
    case 'play': return <><b>{h.words?.find((w) => w.isMain)?.word}</b>{h.words?.length > 1 && <span className="muted"> +{h.words.length - 1}</span>} <span className="muted text-xs">{h.coord}</span>{h.bingo && <span className="accent"> BINGO</span>}{h.bonus ? <span className="text-emerald-400"> +{h.bonus}</span> : null}</>;
    case 'exchange': return <span className="muted">exchanged {h.count}</span>;
    case 'pass': return <span className="muted">passed</span>;
    case 'skip': return <span className="muted">turn skipped by host</span>;
    case 'timeout': return <span className="muted">ran out of time</span>;
    case 'lostTurn': return <span className="muted">lost turn (failed challenge)</span>;
    case 'challenged': return <span className="text-rose-300">challenged off: {h.words?.filter((w) => !w.valid).map((w) => w.word).join(', ')}</span>;
    case 'kick': return <span className="muted">left the game</span>;
    default: return h.type;
  }
}

/** Word history, newest first. Clicking a play selects it (highlights it on the board + shows its entry). */
export default function HistoryList({ history = [], onSelect, selectedI, latestI, className = '' }) {
  if (!history.length) return <div className="muted text-sm px-2 py-3">No moves yet.</div>;
  return (
    <ol className={`space-y-1 ${className}`} aria-label="Word history">
      {[...history].reverse().map((h) => {
        const clickable = h.type === 'play' && h.words?.some((w) => w.cells?.length);
        const sel = selectedI === h.i;
        const Tag = clickable ? 'button' : 'div';
        return (
          <li key={`${h.i}-${h.ts}`}>
            <Tag
              className={`w-full text-left text-sm rounded-lg px-2 py-1 ${clickable ? 'hover:bg-white/10 cursor-pointer' : ''} ${sel ? 'bg-white/10 ring-1 ring-amber-400' : ''}`}
              onClick={clickable ? () => onSelect?.(h) : undefined}
              aria-pressed={clickable ? sel : undefined}
              title={clickable ? 'Show on board and look up' : undefined}
            >
              <span className="flex justify-between gap-2">
                <span className="truncate"><span className="muted text-xs tabular-nums">#{h.i}</span> <span className="muted">{h.name}:</span> {describeEntry(h)}{h.i === latestI && <span className="ml-1 text-[10px] px-1 rounded bg-amber-400 text-black font-bold align-middle">LATEST</span>}</span>
                <span className="font-bold tabular-nums">{h.score ? `+${h.score + (h.bonus || 0)}` : ''}</span>
              </span>
            </Tag>
          </li>
        );
      })}
    </ol>
  );
}

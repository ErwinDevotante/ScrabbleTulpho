import React from 'react';

const LM = { 2: 'DL', 3: 'TL' };
const WM = { 2: 'DW', 3: 'TW', 4: 'DW×DW', 6: 'DW×TW', 9: 'TW×TW' };

/**
 * Itemised score. words: [{ word, score, isMain, dir, detail:{letters,wm,sum,score} }]
 * Letters show face value and letter multiplier (only for newly placed tiles); word multiplier follows.
 */
export default function ScoreBreakdown({ words = [], bingoBonus = 0, bonus = 0, total }) {
  const sum = words.reduce((s, w) => s + (w.score || 0), 0) + bingoBonus + bonus;
  return (
    <div className="space-y-2 text-sm" aria-label="Score breakdown">
      {words.map((w, i) => {
        const d = w.detail;
        return (
          <div key={`${w.word}-${i}`} className="panel2 rounded-xl px-3 py-2">
            <div className="flex justify-between items-baseline gap-2">
              <span><b className="tracking-wider">{w.word}</b> <span className="muted text-xs">{w.isMain ? 'main word' : 'cross-word'}{w.dir ? ` ${w.dir === 'H' ? '→' : '↓'}` : ''}</span></span>
              <b className="tabular-nums">{w.score}</b>
            </div>
            {d ? (
              <div className="flex flex-wrap items-center gap-1 mt-1">
                {d.letters.map((x, j) => (
                  <span key={j} className={`sb-chip ${x.n ? 'new' : ''} ${x.b ? 'blank' : ''}`} title={x.n ? 'newly placed tile' : 'tile already on the board'}>
                    <b>{x.l}</b><span>{x.v}</span>{x.lm > 1 && <em>{LM[x.lm] || `×${x.lm}`}</em>}
                  </span>
                ))}
                <span className="muted ml-1">= {d.sum}{d.wm > 1 && <> × {d.wm} <span className="text-xs">({WM[d.wm] || 'word'})</span></>}</span>
              </div>
            ) : null}
          </div>
        );
      })}
      {bingoBonus > 0 && <div className="flex justify-between px-1"><span>🎯 Bingo bonus (all 7 tiles)</span><b>+{bingoBonus}</b></div>}
      {bonus > 0 && <div className="flex justify-between px-1"><span>Failed-challenge bonus</span><b>+{bonus}</b></div>}
      <div className="flex justify-between px-1 pt-1 border-t border-white/10 text-base"><span>Total</span><b className="accent tabular-nums">{total ?? sum}</b></div>
    </div>
  );
}

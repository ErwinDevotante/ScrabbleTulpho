import React from 'react';
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Inline A–Z popover anchored near the target square (viewport coordinates in picker.anchor).
export default function BlankPicker({ picker, onPick, onClose, onRecall }) {
  const a = picker.anchor;
  const W = Math.min(300, window.innerWidth - 16);
  const left = a ? Math.max(8, Math.min(window.innerWidth - W - 8, a.x - W / 2)) : 8;
  const below = a && a.y < 230;
  const top = a ? (below ? a.y + a.h + 6 : Math.max(8, a.y - 6 - 188)) : 80;
  return (
    <div className="fixed inset-0 z-40" onClick={onClose} data-blank-picker>
      <div className="panel rounded-2xl p-2 pop absolute shadow-2xl" style={{ left, top, width: W }} onClick={(e) => e.stopPropagation()}>
        <div className="text-xs muted px-1 pb-1 flex justify-between">
          <span>Which letter is the blank?{picker.current ? ` Now ${picker.current}.` : ''}</span>
          <button className="underline" onClick={onClose}>close</button>
        </div>
        <div className="grid grid-cols-9 gap-1">
          {ALPHA.split('').map((L) => (
            <button key={L} className={`btn py-1.5 px-0 text-base font-bold ${picker.current === L ? 'btn-accent' : ''}`} onClick={() => onPick(L)}>{L}</button>
          ))}
        </div>
        {onRecall && <button className="btn w-full mt-1.5 py-1 text-sm" onClick={onRecall}>Take this tile back</button>}
      </div>
    </div>
  );
}

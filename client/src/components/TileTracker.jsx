import React from 'react';
import { DISTRIBUTION } from '@shared/tileDistribution.js';

// Unseen tiles = everything not on the board, minus your own rack. Detail level follows settings.tileInfo.
export default function TileTracker({ state, rack = [] }) {
  const info = state.settings.tileInfo;
  if (info !== 'full' || !state.remaining) {
    return <div className="text-center py-4"><div className="text-4xl font-black">{state.bagCount}</div><div className="muted text-sm">tiles left in the bag</div></div>;
  }
  const rem = { ...state.remaining };
  for (const t of rack) rem[t.letter] = Math.max(0, (rem[t.letter] || 0) - 1);
  const letters = Object.keys(DISTRIBUTION).sort((a, b) => (a === '?') - (b === '?') || a.localeCompare(b));
  const total = letters.reduce((n, l) => n + (rem[l] || 0), 0);
  return (
    <div>
      <div className="text-sm muted mb-2">{total} tiles: {state.bagCount} in the bag, the rest on racks</div>
      <div className="grid grid-cols-9 gap-1" data-tracker>
        {letters.map((l) => (
          <div key={l} className={`panel2 rounded-lg text-center py-1 ${rem[l] ? '' : 'opacity-30'}`}>
            <div className="font-black leading-none">{l === '?' ? '_' : l}</div>
            <div className="text-[11px] muted tabular-nums">{rem[l] || 0}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

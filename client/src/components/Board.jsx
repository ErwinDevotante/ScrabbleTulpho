import React, { memo, useMemo } from 'react';
import { BOARD_SIZE, PREMIUM, PREMIUM_LABEL, PREMIUM_LONG } from '@shared/boardConfig.js';

export function Tile({ letter, value, blank, className = '', fontSize }) {
  return (
    <div className={`tile ${blank ? 'blank' : ''} ${className}`} style={{ fontSize }}>
      <span className="l">{letter}</span>
      {!blank && value > 0 && <span className="v">{value}</span>}
    </div>
  );
}

/**
 * Generic square board view.
 * - rows/cols window: `view = { r0, c0, size }` (defaults to full 15x15)
 * - `pending`: Map key "r,c" -> placement (local, phone only)
 * - `aim`: { r, c, dir, count } aiming cursor (host) — shows trail, never letters
 */
function BoardImpl({
  board, view, pending, lastMove, tentativeCells, cursor, aim, onCellClick, onTileClick, selectedWordCells, longLabels = false, animate = true,
}) {
  const r0 = view?.r0 ?? 0, c0 = view?.c0 ?? 0, size = view?.size ?? BOARD_SIZE;
  const cellFont = `calc(100cqmin / ${size} * ${size === BOARD_SIZE ? 0.56 : 0.5})`;
  const labelFont = `calc(100cqmin / ${size} * ${longLabels ? 0.2 : 0.37})`;
  const keyed = (cells) => new Set((cells || []).map(({ r, c }) => `${r},${c}`));
  const lastSet = useMemo(() => keyed(lastMove?.cells), [lastMove]);
  const lastWord = useMemo(() => keyed(lastMove?.wordCells), [lastMove]);
  const tent = useMemo(() => keyed(tentativeCells), [tentativeCells]);
  const selectedWord = useMemo(() => keyed(selectedWordCells), [selectedWordCells]);
  const trail = new Set();
  if (aim) {
    let { r, c } = aim; let n = Math.max(1, aim.count || 1);
    while (n > 0 && r < BOARD_SIZE && c < BOARD_SIZE) {
      if (!board[r][c]) { trail.add(`${r},${c}`); n--; }
      if (aim.dir === 'V') r++; else c++;
    }
  }
  const cells = [];
  for (let r = r0; r < r0 + size; r++) {
    for (let c = c0; c < c0 + size; c++) {
      const k = `${r},${c}`;
      const t = board[r]?.[c];
      const p = pending?.get(k);
      const prem = PREMIUM[r][c];
      const isCursor = cursor && cursor.r === r && cursor.c === c;
      const isAim = aim && aim.r === r && aim.c === c;
      let cls = `cell ${prem || ''}`;
      if (isCursor) cls += ' cursor';
      if (selectedWord.has(k)) cls += ' selected-word-cell';
      if (isAim) cls += ' aim'; else if (trail.has(k)) cls += ' aim-trail';
      cells.push(
        <div key={k} data-r={r} data-c={c} className={cls} onClick={() => { if (t && onTileClick) onTileClick(r, c); else onCellClick?.(r, c); }} style={{ fontSize: cellFont }}>
          {!t && !p && prem && (
            <span className="plabel" style={{ fontSize: prem === 'ST' ? cellFont : labelFont }}>
              {longLabels && prem !== 'ST' ? PREMIUM_LONG[prem].split(' ').map((w) => <div key={w}>{w}</div>) : PREMIUM_LABEL[prem]}
            </span>
          )}
          {t && (
            <Tile
              key={`${k}-${t.n}`}
              letter={t.letter} value={t.value} blank={t.blank}
              className={`${animate && lastSet.has(k) ? 'drop' : ''} ${lastSet.has(k) ? 'last-new' : lastWord.has(k) ? 'last' : ''} ${tent.has(k) ? 'tentative' : ''}`}
            />
          )}
          {p && <Tile letter={p.letter} value={p.value} blank={p.blank} className="pending" />}
          {isCursor && !t && !p && <span className="arrow" style={{ fontSize: cellFont }}>{cursor.dir === 'V' ? '↓' : '→'}</span>}
        </div>
      );
    }
  }
  return (
    <div className="board" style={{ gridTemplateColumns: `repeat(${size}, 1fr)`, gridTemplateRows: `repeat(${size}, 1fr)` }}>
      {cells}
    </div>
  );
}

const Board = memo(BoardImpl);
export default Board;

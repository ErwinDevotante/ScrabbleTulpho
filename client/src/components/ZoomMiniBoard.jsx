import React, { useRef } from 'react';
import Board from './Board.jsx';
import { BOARD_SIZE } from '@shared/boardConfig.js';

export const ZOOM = 7;

/** Window origin that keeps (r,c) inside a 7x7 view, clamped to the board. */
export function zoomWindow(r, c) {
  const clamp = (v) => Math.max(0, Math.min(BOARD_SIZE - ZOOM, v));
  return { r0: clamp(r - 3), c0: clamp(c - 3), size: ZOOM };
}

/**
 * Phone board: full 15x15 overview, or a zoomed 7x7 around the cursor.
 */
export default function ZoomMiniBoard({ board, pending, cursor, zoom, view, lastMove, tentativeCells, selectedWordCells, onCellClick, onTileClick, onPan }) {
  const pointer = useRef(null);
  const suppressClick = useRef(false);
  const finishPan = (e) => {
    if (!pointer.current) return;
    const dx = e.clientX - pointer.current.x;
    const dy = e.clientY - pointer.current.y;
    pointer.current = null;
    if (Math.abs(dx) + Math.abs(dy) > 24) {
      suppressClick.current = true;
      // Dragging the board moves the viewing window in the opposite direction.
      onPan?.(Math.abs(dy) > 18 ? (dy > 0 ? -2 : 2) : 0, Math.abs(dx) > 18 ? (dx > 0 ? -2 : 2) : 0);
      setTimeout(() => { suppressClick.current = false; }, 0);
    }
  };
  const onWheel = (e) => {
    if (!zoom) return;
    e.preventDefault();
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) onPan?.(e.deltaY > 0 ? 2 : -2, 0);
    else onPan?.(0, e.deltaX > 0 ? 2 : -2);
  };
  return (
    <div
      className={`board-wrap w-full h-full ${zoom ? 'zoom-pan-surface' : ''}`}
      onPointerDown={zoom ? (e) => { pointer.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture?.(e.pointerId); } : undefined}
      onPointerUp={zoom ? finishPan : undefined}
      onPointerCancel={() => { pointer.current = null; }}
      onWheel={onWheel}
      onClickCapture={(e) => { if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); } }}
    >
      <Board
        board={board}
        view={zoom ? view : null}
        pending={pending}
        cursor={cursor}
        lastMove={lastMove}
        tentativeCells={tentativeCells}
        selectedWordCells={selectedWordCells}
        onCellClick={onCellClick}
        onTileClick={onTileClick}
        animate={false}
      />
    </div>
  );
}

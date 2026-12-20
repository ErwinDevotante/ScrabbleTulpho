import React, { useRef, useState } from 'react';

/**
 * Phone rack. Tap to place; press-and-drag sideways to reorder; drag a tile out of the rack onto a board
 * square to place it there (onDropOutside(tile, clientX, clientY)).
 * props: tiles (ordered), usedIds:Set, onTap(tile), onReorder(newOrderIds), onDropOutside, big, blurred, selectable/selected
 */
export default function TileRack({ tiles, usedIds, onTap, onReorder, onDropOutside, onDragMove, big = false, blurred = false, selected, onSelect }) {
  const rowRef = useRef(null);
  const drag = useRef(null);
  const [dragId, setDragId] = useState(null);
  const [ghost, setGhost] = useState(null); // { x, y, tile } while dragging out of the rack
  const onPointerDown = (e, tile) => {
    drag.current = { id: tile.id, x: e.clientX, y: e.clientY, moved: false };
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* synthetic event */ }
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12) { d.moved = true; setDragId(d.id); }
    if (!d.moved) return;
    const box = rowRef.current.getBoundingClientRect();
    const outside = !!onDropOutside && (e.clientY < box.top - 14 || e.clientY > box.bottom + 40);
    d.outside = outside;
    if (outside) {
      const tile = tiles.find((t) => t.id === d.id);
      setGhost({ x: e.clientX, y: e.clientY, tile });
      onDragMove?.(e.clientX, e.clientY);
      return;
    }
    setGhost(null); onDragMove?.(null);
    const els = [...rowRef.current.querySelectorAll('[data-tid]')];
    const over = els.find((el) => { const b = el.getBoundingClientRect(); return e.clientX >= b.left && e.clientX <= b.right; });
    const overId = over?.dataset.tid;
    if (overId && overId !== d.id) {
      const ids = tiles.map((t) => t.id);
      const from = ids.indexOf(d.id), to = ids.indexOf(overId);
      ids.splice(to, 0, ids.splice(from, 1)[0]);
      onReorder?.(ids);
    }
  };
  const endDrag = () => { drag.current = null; setDragId(null); setGhost(null); onDragMove?.(null); };
  const onPointerUp = (e, tile) => {
    const d = drag.current;
    endDrag();
    if (d?.moved && d.outside) onDropOutside?.(tile, e.clientX, e.clientY);
    if (d && !d.moved) {
      if (onSelect) onSelect(tile);
      else if (!usedIds?.has(tile.id)) onTap?.(tile);
    }
  };

  return (
    <div
      ref={rowRef}
      data-rack
      className={`grid grid-cols-7 ${big ? 'gap-2.5 px-2' : 'gap-1.5 px-1.5'} w-full ${blurred ? 'blur-rack' : ''}`}
      onPointerMove={onPointerMove}
    >
      {tiles.map((t) => (
        <div
          key={t.id}
          data-tid={t.id}
          className={`rtile ${usedIds?.has(t.id) ? 'used' : ''} ${selected?.has(t.id) ? 'sel' : ''} ${dragId === t.id ? 'dragging' : ''}`}
          style={{ fontSize: big ? 'min(9vw, 7vh)' : 'min(7vw, 4.4vh)' }}
          onPointerDown={(e) => onPointerDown(e, t)}
          onPointerUp={(e) => onPointerUp(e, t)}
          onPointerCancel={endDrag}
        >
          <span>{t.letter === '?' ? '' : t.letter}</span>
          {t.letter !== '?' && <span className="v">{t.value}</span>}
        </div>
      ))}
      {Array.from({ length: Math.max(0, 7 - tiles.length) }).map((_, i) => <div key={`e${i}`} />)}
      {ghost && (
        <div className="drag-ghost rtile" style={{ left: ghost.x, top: ghost.y, width: 52, fontSize: 28 }} aria-hidden="true">
          <span>{ghost.tile.letter === '?' ? '' : ghost.tile.letter}</span>
          {ghost.tile.letter !== '?' && <span className="v">{ghost.tile.value}</span>}
        </div>
      )}
    </div>
  );
}

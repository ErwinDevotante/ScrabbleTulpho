import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import Board from './Board.jsx';
import { boundsOf, runMove, reducedMotion } from '../camera.js';
import { BOARD_SIZE } from '@shared/boardConfig.js';

const MIN_SCALE = 1, MAX_SCALE = 3.2, DOUBLE_TAP_SCALE = 2.2, EDGE = 36, PILL = 50, STRIP = 44;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = (t) => 1 - Math.pow(1 - t, 3);

/**
 * Webpage-style board viewport shared by phone, host and spectator.
 *  - GPU transform (translate3d + scale 1.0–3.2) on an inner square stage; the rest of the UI stays at 1.0x.
 *  - Pinch zoom around the gesture midpoint, 1-finger/mouse drag-pan (when zoomed) with inertia and edge clamping,
 *    double-tap toggle 1.0x ⇄ 2.2x, Ctrl+wheel / trackpad pinch zoom at the cursor, floating −/1.0x/+ pill.
 *  - Imperative API (ref): cellAt(x,y), cellRect(r,c), hoverCell(r,c), reset(), zoomToCell(r,c,scale), focusCells(cells,{returnAfter}),
 *    ensureVisible(r,c), edgePan(x,y) (auto-pan while dragging a tile), getScale().
 *  - Dragging an unsubmitted (draft) tile reports onDraftDrop({r,c}, clientX, clientY).
 */
const InteractiveBoardViewport = forwardRef(function InteractiveBoardViewport({
  board, pending, cursor, aim, lastMove, tentativeCells, selectedWordCells, onCellClick, onTileClick, onDraftDrop,
  resetKey, longLabels = false, animate = true, controls = true, className = '',
}, ref) {
  const wrap = useRef(null);
  const stage = useRef(null);
  const [side, setSide] = useState(0);
  const [pillSide, setPillSide] = useState(false); // vertical pill beside the board (wide screens)
  // Stable callbacks keep the memoised 225-square board from re-rendering on every clock tick.
  const cb = useRef({}); cb.current = { onCellClick, onTileClick };
  const cellClick = useCallback((r, c) => cb.current.onCellClick?.(r, c), []);
  const tileClick = useCallback((r, c) => (cb.current.onTileClick || cb.current.onCellClick)?.(r, c), []);
  const [scaleLabel, setScaleLabel] = useState(1);
  const [ghost, setGhost] = useState(null); // dragging a draft tile
  const T = useRef({ x: 0, y: 0, s: 1 });
  const size = useRef({ w: 0, h: 0, side: 0 });
  const anim = useRef(0); const inertia = useRef(0); const returnTimer = useRef(0);
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  const suppress = useRef(false);
  const hover = useRef(null);
  const edge = useRef({ x: null, y: null, raf: 0 });
  const labelTimer = useRef(0);

  const clampT = (t) => {
    const { w, h, side: S } = size.current;
    const cw = S * t.s, ch = S * t.s;
    return {
      s: t.s,
      x: cw <= w ? Math.max(0, Math.min((w - cw) / 2, h - ch < PILL && w - S >= STRIP ? w - cw - STRIP : Infinity)) : clamp(t.x, w - cw, 0),
      // when there is spare height, leave room for the zoom pill below the board instead of covering squares
      y: ch <= h ? Math.max(0, Math.min((h - ch) / 2, h - ch - PILL)) : clamp(t.y, h - ch, 0),
    };
  };
  const apply = useCallback((t, { label = true } = {}) => {
    const c = clampT(t);
    T.current = c;
    if (stage.current) stage.current.style.transform = `translate3d(${c.x}px, ${c.y}px, 0) scale(${c.s})`;
    if (label) { cancelAnimationFrame(labelTimer.current); labelTimer.current = requestAnimationFrame(() => setScaleLabel(Math.round(c.s * 10) / 10)); }
    return c;
  }, []);

  const cancelMove = useRef(() => {});
  const stop = () => { cancelMove.current(); cancelAnimationFrame(anim.current); cancelAnimationFrame(inertia.current); clearTimeout(returnTimer.current); };
  const animateTo = useCallback((target, ms = 240) => {
    cancelAnimationFrame(anim.current); cancelAnimationFrame(inertia.current);
    const from = { ...T.current }; const to = clampT(target); const t0 = performance.now();
    const step = (now) => {
      const k = ease(Math.min(1, (now - t0) / ms));
      apply({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, s: from.s + (to.s - from.s) * k });
      if (k < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }, [apply]);

  /** Transform that puts board fraction (fx,fy) (0–1) at the viewport centre at scale s. */
  const centreOn = (fx, fy, s) => {
    const { w, h, side: S } = size.current;
    return { s, x: w / 2 - fx * S * s, y: h / 2 - fy * S * s };
  };
  const zoomAbout = (px, py, s2) => {
    const t = T.current; const s = clamp(s2, MIN_SCALE, MAX_SCALE);
    const wx = (px - t.x) / t.s, wy = (py - t.y) / t.s;
    return { s, x: px - wx * s, y: py - wy * s };
  };

  // ── sizing ──
  useLayoutEffect(() => {
    const el = wrap.current; if (!el) return;
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight, S = Math.floor(Math.min(w, h));
      size.current = { w, h, side: S };
      setSide(S);
      setPillSide(h - S < PILL && w - S >= STRIP);
      apply(T.current, { label: false });
    };
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el);
    return () => ro.disconnect();
  }, [apply]);

  useEffect(() => { if (resetKey !== undefined) animateTo({ s: 1, x: 0, y: 0 }); }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stop(); cancelAnimationFrame(edge.current.raf); }, []);

  // ── wheel (needs a non-passive listener) ──
  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const onWheel = (e) => {
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left, py = e.clientY - rect.top;
      if (e.ctrlKey || e.metaKey) { // Ctrl+wheel and trackpad pinch (browsers send ctrlKey)
        e.preventDefault(); stop();
        apply(zoomAbout(px, py, T.current.s * Math.exp(-e.deltaY * 0.01)));
      } else if (T.current.s > 1.001) { // plain wheel pans while zoomed
        e.preventDefault(); stop();
        apply({ ...T.current, x: T.current.x - e.deltaX, y: T.current.y - e.deltaY });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [apply]);

  // ── pointer gestures ──
  const local = (e) => { const r = wrap.current.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  const onPointerDown = (e) => {
    if (e.target.closest?.('[data-vp-ui]')) return;
    stop();
    pointers.current.set(e.pointerId, local(e));
    const draft = e.target.closest?.('.tile.pending');
    if (pointers.current.size === 1) {
      const cell = draft?.closest('[data-r]');
      gesture.current = { type: 'maybe', id: e.pointerId, start: local(e), moved: false, last: local(e), lastT: performance.now(), vx: 0, vy: 0,
        draft: cell ? { r: +cell.dataset.r, c: +cell.dataset.c } : null };
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { type: 'pinch', d0: dist(a, b), s0: T.current.s, mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, t0: { ...T.current }, moved: true };
      suppress.current = true;
      setGhost(null); setHover(null);
    }
  };
  const setHover = (cell) => {
    const key = cell ? `${cell.r},${cell.c}` : null;
    if (hover.current?.key === key) return;
    hover.current?.el?.classList.remove('drop-target');
    const el = cell ? stage.current?.querySelector(`[data-r="${cell.r}"][data-c="${cell.c}"]`) : null;
    el?.classList.add('drop-target');
    hover.current = { key, el };
  };
  const onPointerMove = (e) => {
    const g = gesture.current;
    if (!pointers.current.has(e.pointerId) || !g) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (g.type === 'pinch') {
      const [a, b] = [...pointers.current.values()];
      if (!a || !b) return;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const s = clamp(g.s0 * (dist(a, b) / (g.d0 || 1)), MIN_SCALE, MAX_SCALE);
      // keep the board point that was under the initial midpoint under the current midpoint
      const wx = (g.mid0.x - g.t0.x) / g.s0, wy = (g.mid0.y - g.t0.y) / g.s0;
      apply({ s, x: mid.x - wx * s, y: mid.y - wy * s });
      return;
    }
    if (e.pointerId !== g.id) return;
    const dx = p.x - g.last.x, dy = p.y - g.last.y;
    if (!g.moved && Math.hypot(p.x - g.start.x, p.y - g.start.y) > 8) {
      g.moved = true;
      if (g.draft && onDraftDrop) { g.type = 'draft'; wrap.current.setPointerCapture?.(e.pointerId); }
      else if (T.current.s > 1.001) { g.type = 'pan'; wrap.current.setPointerCapture?.(e.pointerId); }
    }
    if (g.type === 'draft') {
      const tile = pending?.get(`${g.draft.r},${g.draft.c}`);
      setGhost({ x: e.clientX, y: e.clientY, tile });
      setHover(cellAt(e.clientX, e.clientY));
      edgePan(e.clientX, e.clientY);
    } else if (g.type === 'pan') {
      const dt = Math.max(1, performance.now() - g.lastT);
      g.vx = 0.8 * g.vx + 0.2 * (dx / dt); g.vy = 0.8 * g.vy + 0.2 * (dy / dt);
      apply({ ...T.current, x: T.current.x + dx, y: T.current.y + dy }, { label: false });
    }
    if (g.moved) suppress.current = true;
    g.last = p; g.lastT = performance.now();
  };
  const onPointerUp = (e) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (!g) return;
    if (g.type === 'pinch') { if (pointers.current.size < 2) { gesture.current = null; pointers.current.clear(); setTimeout(() => { suppress.current = false; }, 60); } return; }
    if (e.pointerId !== g.id) return;
    gesture.current = null;
    if (g.type === 'draft') {
      setGhost(null); setHover(null); edgePan(null);
      onDraftDrop?.(g.draft, e.clientX, e.clientY);
      setTimeout(() => { suppress.current = false; }, 0);
      return;
    }
    if (g.type === 'pan') {
      let vx = g.vx * 16, vy = g.vy * 16; // px per frame
      const glide = () => {
        vx *= 0.94; vy *= 0.94;
        if (Math.hypot(vx, vy) < 0.4) return;
        apply({ ...T.current, x: T.current.x + vx, y: T.current.y + vy }, { label: false });
        inertia.current = requestAnimationFrame(glide);
      };
      if (Math.hypot(vx, vy) > 1) inertia.current = requestAnimationFrame(glide);
      setScaleLabel(Math.round(T.current.s * 10) / 10);
      setTimeout(() => { suppress.current = false; }, 0);
      return;
    }
    if (!g.moved) { // a tap: double-tap toggles zoom
      const now = performance.now(), p = local(e), lt = lastTap.current;
      if (now - lt.t < 320 && Math.hypot(p.x - lt.x, p.y - lt.y) < 28) {
        lastTap.current = { t: 0, x: 0, y: 0 };
        suppress.current = true; // the second tap means "zoom", not "turn the arrow"
        setTimeout(() => { suppress.current = false; }, 0);
        if (T.current.s > 1.05) animateTo({ s: 1, x: 0, y: 0 });
        else animateTo(centreOnPoint(p.x, p.y, DOUBLE_TAP_SCALE));
        return;
      }
      lastTap.current = { t: now, x: p.x, y: p.y };
    }
    suppress.current = false;
  };
  const onPointerCancel = (e) => { pointers.current.delete(e.pointerId); gesture.current = null; setGhost(null); setHover(null); edgePan(null); suppress.current = false; };
  const centreOnPoint = (px, py, s) => { const t = T.current; return centreOn((px - t.x) / t.s / size.current.side, (py - t.y) / t.s / size.current.side, s); };

  // ── helpers exposed to parents ──
  const cellAt = (x, y) => {
    const rect = stage.current?.getBoundingClientRect(); if (!rect || !rect.width) return null;
    const c = Math.floor(((x - rect.left) / rect.width) * BOARD_SIZE), r = Math.floor(((y - rect.top) / rect.height) * BOARD_SIZE);
    return r >= 0 && c >= 0 && r < BOARD_SIZE && c < BOARD_SIZE ? { r, c } : null;
  };
  const cellRect = (r, c) => {
    const rect = stage.current?.getBoundingClientRect(); if (!rect) return null;
    const cs = rect.width / BOARD_SIZE;
    return { left: rect.left + c * cs, top: rect.top + r * cs, width: cs, height: cs };
  };
  function edgePan(x, y) {
    const st = edge.current;
    if (x == null) { st.x = st.y = null; cancelAnimationFrame(st.raf); st.raf = 0; return; }
    st.x = x; st.y = y;
    if (st.raf || T.current.s <= 1.001) return;
    const loop = () => {
      const rect = wrap.current?.getBoundingClientRect();
      if (!rect || st.x == null) { st.raf = 0; return; }
      let vx = 0, vy = 0;
      if (st.x < rect.left + EDGE) vx = (rect.left + EDGE - st.x) / 3;
      else if (st.x > rect.right - EDGE) vx = -(st.x - (rect.right - EDGE)) / 3;
      if (st.y < rect.top + EDGE) vy = (rect.top + EDGE - st.y) / 3;
      else if (st.y > rect.bottom - EDGE) vy = -(st.y - (rect.bottom - EDGE)) / 3;
      if (vx || vy) { apply({ ...T.current, x: T.current.x + vx, y: T.current.y + vy }, { label: false }); setHover(cellAt(st.x, st.y)); }
      st.raf = requestAnimationFrame(loop);
    };
    st.raf = requestAnimationFrame(loop);
  }

  /** Transform that fills ~70% of the viewport with `cells`. */
  const framing = (cells, max = MAX_SCALE) => {
    const b = boundsOf(cells);
    return centreOn((b.c + 0.5) / BOARD_SIZE, (b.r + 0.5) / BOARD_SIZE, clamp((BOARD_SIZE / Math.max(b.span, 3)) * 0.7, 1.25, max));
  };
  const goHome = (ms = 700) => animateTo({ s: 1, x: 0, y: 0 }, ms);

  useImperativeHandle(ref, () => ({
    followDraft: (cells) => { cancelMove.current(); if (cells?.length) animateTo(framing(cells, 1.9), 480); },
    /** Action camera: close in on each tile as it lands, show the finished word, pull back. */
    playMove: (cells, word) => {
      cancelMove.current(); clearTimeout(returnTimer.current);
      if (reducedMotion()) return;
      cancelMove.current = runMove(cells, {
        tile: (c, i) => animateTo(framing([c], 2.7), i ? 300 : 380),
        word: () => animateTo(framing(word, 2.4), 420),
        done: () => goHome(),
      });
    },
    cellAt, cellRect, hoverCell: setHover, edgePan,
    getScale: () => T.current.s,
    reset: () => { cancelMove.current(); goHome(320); },
    zoomToCell: (r, c, s = DOUBLE_TAP_SCALE) => animateTo(centreOn((c + 0.5) / BOARD_SIZE, (r + 0.5) / BOARD_SIZE, clamp(s, MIN_SCALE, MAX_SCALE))),
    /** Smoothly zoom so `cells` fill ~70% of the viewport; optionally ease back to 1.0x after `returnAfter` ms. */
    focusCells: (cells, { returnAfter = 0 } = {}) => {
      if (!cells?.length) return;
      cancelMove.current();
      animateTo(framing(cells), 420);
      clearTimeout(returnTimer.current);
      if (returnAfter) returnTimer.current = setTimeout(() => animateTo({ s: 1, x: 0, y: 0 }, 520), returnAfter);
    },
    /** Pan (not zoom) just enough that cell (r,c) is comfortably on screen. */
    ensureVisible: (r, c) => {
      const t = T.current; if (t.s <= 1.001) return;
      const { w, h, side: S } = size.current, cs = S * t.s / BOARD_SIZE, pad = cs * 1.2;
      const x = t.x + c * cs, y = t.y + r * cs;
      let nx = t.x, ny = t.y;
      if (x < pad) nx += pad - x; else if (x + cs > w - pad) nx -= x + cs - (w - pad);
      if (y < pad) ny += pad - y; else if (y + cs > h - pad) ny -= y + cs - (h - pad);
      if (nx !== t.x || ny !== t.y) animateTo({ ...t, x: nx, y: ny }, 200);
    },
  }));

  const step = (f) => {
    const { w, h } = size.current;
    animateTo(zoomAbout(w / 2, h / 2, T.current.s * f), 180);
  };

  return (
    <div ref={wrap} className={`bv ${className}`} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
      onClickCapture={(e) => { if (suppress.current) { e.preventDefault(); e.stopPropagation(); } }}>
      <div ref={stage} className="bv-stage board-wrap" style={{ width: side, height: side }}>
        <Board board={board} pending={pending} cursor={cursor} aim={aim} lastMove={lastMove} tentativeCells={tentativeCells}
          selectedWordCells={selectedWordCells} onCellClick={cellClick} onTileClick={tileClick} longLabels={longLabels} animate={animate} />
      </div>
      {controls && (
        <div className={`bv-zoom ${pillSide ? 'side' : ''}`} data-vp-ui role="group" aria-label="Board zoom">
          <button aria-label="Zoom out" onClick={() => step(1 / 1.35)} disabled={scaleLabel <= 1}>−</button>
          <button aria-label="Reset zoom" className="bv-reset" onClick={() => animateTo({ s: 1, x: 0, y: 0 })}>{scaleLabel.toFixed(1)}x</button>
          <button aria-label="Zoom in" onClick={() => step(1.35)} disabled={scaleLabel >= MAX_SCALE}>+</button>
        </div>
      )}
      {ghost?.tile && (
        <div className="drag-ghost rtile" style={{ left: ghost.x, top: ghost.y, width: 52, fontSize: 28 }} aria-hidden="true">
          <span>{ghost.tile.blank ? ghost.tile.letter.toLowerCase() : ghost.tile.letter}</span>
          {!ghost.tile.blank && <span className="v">{ghost.tile.value}</span>}
        </div>
      )}
    </div>
  );
});

export default InteractiveBoardViewport;

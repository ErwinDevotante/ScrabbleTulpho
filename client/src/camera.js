// Timing shared by the flat board, the 3D board, the sounds and the action camera, so they stay in step.
export const TILE_STEP_MS = 260;  // gap between two tiles landing
export const TILE_LAND_MS = 340;  // a tile touches the board this long after it starts falling
export const WORD_HOLD_MS = 1500; // how long the finished word is framed before the camera pulls back
export const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
export const boundsOf = (cells) => {
  const rs = cells.map((c) => c.r), cs = cells.map((c) => c.c);
  const r0 = Math.min(...rs), r1 = Math.max(...rs), c0 = Math.min(...cs), c1 = Math.max(...cs);
  return { r: (r0 + r1) / 2, c: (c0 + c1) / 2, span: Math.max(r1 - r0, c1 - c0) + 1 };
};
/** Run `tile(cell, i)` as each tile falls, `word()` once they are down, then `done()`. Returns a cancel function. */
export function runMove(cells, { tile, word, done }) {
  const ids = cells.map((c, i) => setTimeout(() => tile(c, i), i * TILE_STEP_MS));
  const landed = cells.length * TILE_STEP_MS + 260;
  ids.push(setTimeout(word, landed), setTimeout(done, landed + WORD_HOLD_MS));
  return () => ids.forEach(clearTimeout);
}

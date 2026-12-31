// Placement validation + scoring. Pure functions shared by server (authoritative) and
// client (live score preview). Dictionary validity is NOT checked here.
//
// board[r][c] = null | { letter, value, blank }
// placement   = { r, c, letter, value, blank, tileId }

import {
  BOARD_SIZE, CENTER, BINGO_BONUS, RACK_SIZE, inBounds, letterMultiplier, wordMultiplier, coordLabel,
} from './boardConfig.js';

export function boardIsEmpty(board) {
  for (let r = 0; r < BOARD_SIZE; r++) for (let c = 0; c < BOARD_SIZE; c++) if (board[r][c]) return false;
  return true;
}

function makeGetter(board, placements) {
  const map = new Map(placements.map((p) => [p.r * BOARD_SIZE + p.c, p]));
  return (r, c) => {
    if (!inBounds(r, c)) return null;
    const p = map.get(r * BOARD_SIZE + c);
    if (p) return { ...p, isNew: true };
    const t = board[r][c];
    return t ? { ...t, r, c, isNew: false } : null;
  };
}

/** Collect the contiguous word through (r,c) along (dr,dc). */
function wordAt(get, r, c, dr, dc) {
  let sr = r, sc = c;
  while (get(sr - dr, sc - dc)) { sr -= dr; sc -= dc; }
  const cells = [];
  let cr = sr, cc = sc;
  while (get(cr, cc)) { cells.push({ ...get(cr, cc), r: cr, c: cc }); cr += dr; cc += dc; }
  return cells;
}

export function scoreWordCells(cells) {
  let sum = 0, wm = 1;
  for (const cell of cells) {
    const v = cell.blank ? 0 : cell.value || 0;
    if (cell.isNew) {
      sum += v * letterMultiplier(cell.r, cell.c);
      wm *= wordMultiplier(cell.r, cell.c);
    } else sum += v;
  }
  return sum * wm;
}

/**
 * Itemised score for one word: each letter's face value, its letter multiplier (only under newly placed
 * tiles), the word multiplier and the resulting score. Pure; same arithmetic as scoreWordCells().
 * -> { letters:[{l, v, lm, n, b}], wm, sum, score }   (v = face value, lm = letter mult, n = newly placed, b = blank)
 */
export function wordBreakdown(cells) {
  let sum = 0, wm = 1;
  const letters = cells.map((cell) => {
    const v = cell.blank ? 0 : cell.value || 0;
    const lm = cell.isNew ? letterMultiplier(cell.r, cell.c) : 1;
    if (cell.isNew) wm *= wordMultiplier(cell.r, cell.c);
    sum += v * lm;
    return { l: cell.letter, v, lm, n: !!cell.isNew, b: !!cell.blank };
  });
  return { letters, wm, sum, score: sum * wm };
}

/**
 * Validate geometry and score a move.
 * Returns { ok:true, words:[{word,score,cells,isMain}], score, bingo, dir, coord }
 *      or { ok:false, error }
 */
export function evaluateMove(board, placements) {
  if (!placements || placements.length === 0) return { ok: false, error: 'Place at least one tile.' };
  if (placements.length > RACK_SIZE) return { ok: false, error: 'Too many tiles.' };
  const seen = new Set();
  for (const p of placements) {
    if (!inBounds(p.r, p.c)) return { ok: false, error: 'Tile off the board.' };
    if (board[p.r][p.c]) return { ok: false, error: 'Square already occupied.' };
    const k = p.r * BOARD_SIZE + p.c;
    if (seen.has(k)) return { ok: false, error: 'Two tiles on one square.' };
    seen.add(k);
    if (!/^[A-Z]$/.test(p.letter || '')) return { ok: false, error: 'Assign a letter to your blank.' };
  }

  const sameRow = placements.every((p) => p.r === placements[0].r);
  const sameCol = placements.every((p) => p.c === placements[0].c);
  if (!sameRow && !sameCol) return { ok: false, error: 'Tiles must be in one row or column.' };

  const get = makeGetter(board, placements);
  const first = boardIsEmpty(board);

  // Determine direction
  let dir;
  if (placements.length > 1) dir = sameRow ? 'H' : 'V';
  else {
    const p = placements[0];
    const h = get(p.r, p.c - 1) || get(p.r, p.c + 1);
    const v = get(p.r - 1, p.c) || get(p.r + 1, p.c);
    dir = h || !v ? 'H' : 'V';
  }
  const [dr, dc] = dir === 'H' ? [0, 1] : [1, 0];

  // Unbroken line
  const sorted = [...placements].sort((a, b) => (dir === 'H' ? a.c - b.c : a.r - b.r));
  const a = sorted[0], b = sorted[sorted.length - 1];
  for (let r = a.r, c = a.c; r <= b.r && c <= b.c; r += dr, c += dc) {
    if (!get(r, c)) return { ok: false, error: 'Tiles must form one unbroken line.' };
  }

  if (first) {
    if (!placements.some((p) => p.r === CENTER.r && p.c === CENTER.c))
      return { ok: false, error: 'First word must cover the center star (H8).' };
    if (placements.length < 2) return { ok: false, error: 'The first word needs at least 2 letters.' };
  } else {
    const touches = placements.some((p) =>
      [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([x, y]) => inBounds(p.r + x, p.c + y) && board[p.r + x][p.c + y])
    );
    if (!touches) return { ok: false, error: 'Word must connect to tiles on the board.' };
  }

  const words = [];
  const main = wordAt(get, a.r, a.c, dr, dc);
  if (main.length >= 2) words.push({ cells: main, isMain: true });
  const [pr, pc] = dir === 'H' ? [1, 0] : [0, 1];
  for (const p of placements) {
    const cross = wordAt(get, p.r, p.c, pr, pc);
    if (cross.length >= 2) words.push({ cells: cross, isMain: false });
  }
  if (words.length === 0) return { ok: false, error: 'Form a valid word.' };
  // single tile whose only word is perpendicular: treat that one as main
  if (!words.some((w) => w.isMain)) words[0].isMain = true;

  let total = 0;
  const out = words.map((w) => {
    const score = scoreWordCells(w.cells);
    total += score;
    return {
      word: w.cells.map((x) => x.letter).join(''),
      score,
      isMain: w.isMain,
      dir: w.cells.length > 1 && w.cells[1].r !== w.cells[0].r ? 'V' : 'H',
      detail: wordBreakdown(w.cells),
      cells: w.cells.map(({ r, c, letter, isNew, blank }) => ({ r, c, letter, isNew, blank: !!blank })),
    };
  });
  const bingo = placements.length === RACK_SIZE;
  if (bingo) total += BINGO_BONUS;
  const mainW = out.find((w) => w.isMain);
  const start = mainW.cells[0];
  const mainDir = mainW.cells.length > 1 && mainW.cells[1].r === start.r ? 'H' : 'V';
  return {
    ok: true,
    words: out,
    score: total,
    bingo,
    dir: mainDir,
    coord: `${coordLabel(start.r, start.c)} ${mainDir === 'H' ? '→' : '↓'}`,
  };
}

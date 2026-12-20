// Official 15x15 Scrabble board layout. Rows/cols are 0-indexed internally.
// Human labels: columns A–O (left→right), rows 1–15 (top→bottom). Center star = H8.

export const BOARD_SIZE = 15;
export const CENTER = { r: 7, c: 7 };
export const RACK_SIZE = 7;
export const BINGO_BONUS = 50;

const TW = [[0,0],[0,7],[0,14],[7,0],[7,14],[14,0],[14,7],[14,14]];
const DW = [[1,1],[2,2],[3,3],[4,4],[1,13],[2,12],[3,11],[4,10],[13,1],[12,2],[11,3],[10,4],[13,13],[12,12],[11,11],[10,10]];
const TL = [[1,5],[1,9],[5,1],[5,5],[5,9],[5,13],[9,1],[9,5],[9,9],[9,13],[13,5],[13,9]];
const DL = [[0,3],[0,11],[2,6],[2,8],[3,0],[3,7],[3,14],[6,2],[6,6],[6,8],[6,12],[7,3],[7,11],
            [8,2],[8,6],[8,8],[8,12],[11,0],[11,7],[11,14],[12,6],[12,8],[14,3],[14,11]];

/** PREMIUM[r][c] ∈ 'TW' | 'DW' | 'TL' | 'DL' | 'ST' (center star, acts as DW) | null */
export const PREMIUM = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
TW.forEach(([r, c]) => (PREMIUM[r][c] = 'TW'));
DW.forEach(([r, c]) => (PREMIUM[r][c] = 'DW'));
TL.forEach(([r, c]) => (PREMIUM[r][c] = 'TL'));
DL.forEach(([r, c]) => (PREMIUM[r][c] = 'DL'));
PREMIUM[CENTER.r][CENTER.c] = 'ST';

export const PREMIUM_LABEL = { TW: '3W', DW: '2W', TL: '3L', DL: '2L', ST: '★' };
export const PREMIUM_LONG = {
  TW: 'TRIPLE WORD', DW: 'DOUBLE WORD', TL: 'TRIPLE LETTER', DL: 'DOUBLE LETTER', ST: '★',
};

export function letterMultiplier(r, c) {
  const p = PREMIUM[r][c];
  return p === 'TL' ? 3 : p === 'DL' ? 2 : 1;
}
export function wordMultiplier(r, c) {
  const p = PREMIUM[r][c];
  return p === 'TW' ? 3 : p === 'DW' || p === 'ST' ? 2 : 1;
}

export const COLS = 'ABCDEFGHIJKLMNO';
/** (7,7) -> "H8" */
export function coordLabel(r, c) {
  return `${COLS[c]}${r + 1}`;
}
export function inBounds(r, c) {
  return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}
export function emptyBoard() {
  return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
}

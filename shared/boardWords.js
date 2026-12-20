// Pure helpers for discovering the words on a board. Shared by the host/spectator board and phones.
// board[r][c] = null | { letter, ... }

/**
 * Words passing through (r,c): the horizontal and/or vertical run (length ≥ 2).
 * A lone tile with no neighbours is returned as a one-letter word.
 * -> [{ dir:'H'|'V', word, cells:[{r,c}] }]   (H before V; [] for an empty square)
 */
export function wordsAt(board, r, c) {
  if (!board?.[r]?.[c]) return [];
  const run = (dr, dc, dir) => {
    let sr = r, sc = c;
    while (board[sr - dr]?.[sc - dc]) { sr -= dr; sc -= dc; }
    const cells = []; let word = '';
    let rr = sr, cc = sc;
    while (board[rr]?.[cc]) { cells.push({ r: rr, c: cc }); word += board[rr][cc].letter; rr += dr; cc += dc; }
    return { dir, word, cells };
  };
  const found = [run(0, 1, 'H'), run(1, 0, 'V')].filter((w) => w.word.length > 1);
  return found.length ? found : [run(0, 1, 'H')];
}

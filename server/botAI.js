// Move generator over the DAWG (classic object trie OR compact flat Uint32Array DAWG)
// with cross-checks + anchors. Used by AI bots and post-game "Best Move You Missed" analysis.
// Final scoring/validation goes through the shared evaluateMove() so bot scores exactly match human scoring.

import { BOARD_SIZE, CENTER } from '../shared/boardConfig.js';
import { evaluateMove, boardIsEmpty } from '../shared/scoring.js';
import { LETTER_VALUES, shuffle } from '../shared/tileDistribution.js';

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Generate legal moves for `rack` on `board`.
 * @returns {Array<{placements, score, words, bingo, coord}>} sorted by score desc
 */
export function generateMoves(board, rack, dict, { timeLimitMs = 2500, maxSteps = 220000 } = {}) {
  if (!dict || (!dict.isFlat && !dict.root) || dict.size === 0 || !rack.length) return [];
  const deadline = Date.now() + timeLimitMs;
  const empty = boardIsEmpty(board);
  const counts = Object.create(null);
  for (const t of rack) counts[t.letter] = (counts[t.letter] || 0) + 1;
  const found = new Map();
  let steps = 0;
  const timedOut = () => ++steps > maxSteps || (steps & 255) === 0 && Date.now() > deadline;

  for (const horiz of [true, false]) {
    // cell accessor in "line/pos" space: lines are rows when horiz, columns otherwise
    const at = (line, pos) => {
      if (line < 0 || line >= BOARD_SIZE || pos < 0 || pos >= BOARD_SIZE) return null;
      return horiz ? board[line][pos] : board[pos][line];
    };
    for (let line = 0; line < BOARD_SIZE; line++) {
      if (steps > maxSteps || Date.now() > deadline) break;
      // cross-checks + anchors for this line
      const cross = new Array(BOARD_SIZE).fill(null); // null = unconstrained, else Set
      const anchor = new Array(BOARD_SIZE).fill(false);
      for (let pos = 0; pos < BOARD_SIZE; pos++) {
        if (at(line, pos)) continue;
        if (empty) { anchor[pos] = line === (horiz ? CENTER.r : CENTER.c) && pos === (horiz ? CENTER.c : CENTER.r); }
        else anchor[pos] = !!(at(line - 1, pos) || at(line + 1, pos) || at(line, pos - 1) || at(line, pos + 1));
        if (at(line - 1, pos) || at(line + 1, pos)) {
          let up = '', down = '';
          for (let l = line - 1; at(l, pos); l--) up = at(l, pos).letter + up;
          for (let l = line + 1; at(l, pos); l++) down += at(l, pos).letter;
          const s = new Set();
          for (const ch of ALPHA) if (dict.has(up + ch + down)) s.add(ch);
          cross[pos] = s;
        }
      }
      const rackLen = rack.length;
      for (let start = 0; start < BOARD_SIZE; start++) {
        if (at(line, start - 1)) continue;
        // pruning: an anchor must be reachable using at most rackLen of our tiles
        let ok = false, used = 0;
        for (let p = start; p < BOARD_SIZE; p++) {
          if (!at(line, p)) { if (anchor[p]) { ok = true; break; } if (++used >= rackLen) break; }
        }
        if (!ok) continue;
        if (steps > maxSteps || Date.now() > deadline) break;
        if (dict.isFlat) extendFlat(line, start, start, dict.rootOffset, 0, [], false);
        else extendObj(line, start, start, dict.root, 0, [], false);
      }

      function extendFlat(line, start, pos, nodeOff, wordLen, placed, touched) {
        const tile = at(line, pos);
        if (tile) {
          const nx = dict.child(nodeOff, tile.letter.charCodeAt(0) - 65);
          if (nx >= 0) extendFlat(line, start, pos + 1, nx, wordLen + 1, placed, touched);
          return;
        }
        if (timedOut()) return;
        const header = dict.u32[nodeOff];
        if (placed.length && touched && (header & 0x80000000) !== 0 && wordLen >= 1) record(placed);
        if (pos >= BOARD_SIZE) return;
        const cs = cross[pos];
        const isAnchor = anchor[pos];
        const edgeCount = header & 0x7fffffff;
        for (let i = 0; i < edgeCount; i++) {
          if (steps > maxSteps) break;
          const entry = dict.u32[nodeOff + 1 + i];
          const ch = String.fromCharCode(65 + (entry >>> 27));
          if (cs && !cs.has(ch)) continue;
          const childOff = entry & 0x07ffffff;
          if (counts[ch] > 0) {
            counts[ch]--;
            placed.push(mk(line, pos, ch, false));
            extendFlat(line, start, pos + 1, childOff, wordLen + 1, placed, touched || isAnchor);
            placed.pop();
            counts[ch]++;
          }
          if (counts['?'] > 0) {
            counts['?']--;
            placed.push(mk(line, pos, ch, true));
            extendFlat(line, start, pos + 1, childOff, wordLen + 1, placed, touched || isAnchor);
            placed.pop();
            counts['?']++;
          }
        }
      }

      function extendObj(line, start, pos, node, wordLen, placed, touched) {
        const tile = at(line, pos);
        if (tile) {
          const nx = node.c[tile.letter];
          if (nx) extendObj(line, start, pos + 1, nx, wordLen + 1, placed, touched);
          return;
        }
        if (timedOut()) return;
        if (placed.length && touched && node.e && wordLen >= 1) record(placed);
        if (pos >= BOARD_SIZE) return;
        const cs = cross[pos];
        const isAnchor = anchor[pos];
        for (const ch in node.c) {
          if (steps > maxSteps) break;
          if (cs && !cs.has(ch)) continue;
          if (counts[ch] > 0) {
            counts[ch]--;
            placed.push(mk(line, pos, ch, false));
            extendObj(line, start, pos + 1, node.c[ch], wordLen + 1, placed, touched || isAnchor);
            placed.pop();
            counts[ch]++;
          }
          if (counts['?'] > 0) {
            counts['?']--;
            placed.push(mk(line, pos, ch, true));
            extendObj(line, start, pos + 1, node.c[ch], wordLen + 1, placed, touched || isAnchor);
            placed.pop();
            counts['?']++;
          }
        }
      }

      function mk(line, pos, ch, blank) {
        const [r, c] = horiz ? [line, pos] : [pos, line];
        return { r, c, letter: ch, blank, value: blank ? 0 : LETTER_VALUES[ch] };
      }
      function record(placed) {
        const key = placed.map((p) => `${p.r},${p.c},${p.letter},${p.blank ? 1 : 0}`).sort().join('|');
        if (!found.has(key)) found.set(key, placed.map((p) => ({ ...p })));
      }
    }
  }

  const moves = [];
  for (const placements of found.values()) {
    const ev = evaluateMove(board, placements);
    if (!ev.ok) continue;
    if (!ev.words.every((w) => dict.has(w.word))) continue;
    moves.push({ placements: assignTileIds(placements, rack), score: ev.score, words: ev.words, bingo: ev.bingo, coord: ev.coord });
  }
  moves.sort((a, b) => b.score - a.score);
  return moves;
}

function assignTileIds(placements, rack) {
  const pool = [...rack];
  return placements.map((p) => {
    const idx = pool.findIndex((t) => (p.blank ? t.letter === '?' : t.letter === p.letter));
    const t = pool.splice(idx, 1)[0];
    return { ...p, tileId: t.id };
  });
}

export function bestMove(board, rack, dict, opts) {
  const m = generateMoves(board, rack, dict, opts);
  return m[0] || null;
}

/** Choose a move according to difficulty. Returns move or null. */
export function chooseBotMove(board, rack, dict, level = 'medium') {
  const moves = generateMoves(board, rack, dict, {
    timeLimitMs: 4000,
    maxSteps: 1500000, // Workers freeze Date.now() while computing, so this step cap is the real limit
  });
  if (!moves.length) return null;
  if (level === 'hard') return moves[0];
  if (level === 'medium') {
    const lo = Math.floor(moves.length * 0.05), hi = Math.max(lo + 1, Math.ceil(moves.length * 0.3));
    return moves[lo + Math.floor(Math.random() * (hi - lo))];
  }
  // easy: short-ish words from the lower-middle of the pack
  const pool = moves.filter((m) => m.placements.length <= 4);
  const src = pool.length ? pool : moves;
  const lo = Math.floor(src.length * 0.4), hi = Math.max(lo + 1, Math.floor(src.length * 0.85));
  return src[lo + Math.floor(Math.random() * (hi - lo))];
}

/** Tiles a bot would like to dump when exchanging. */
export function chooseExchange(rack) {
  const keep = new Set(['?', 'S', 'E', 'R', 'A']);
  const seen = new Set();
  const out = [];
  for (const t of shuffle([...rack])) {
    if (keep.has(t.letter) && !seen.has(t.letter)) { seen.add(t.letter); continue; }
    out.push(t.id);
  }
  return out.length ? out : rack.map((t) => t.id);
}

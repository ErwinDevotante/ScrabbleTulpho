import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Dictionary } from '../server/dictionaryTrie.js';
import { Game, RECONNECT_GRACE_MS } from '../server/gameEngine.js';
import { WordLookup, lookupWord } from '../server/wordLookup.js';
import { emptyBoard } from '../shared/boardConfig.js';
import { evaluateMove, wordBreakdown } from '../shared/scoring.js';
import { wordsAt } from '../shared/boardWords.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const dict = new Dictionary().loadFile(path.join(DATA, 'dictionaries', 'enable1.txt'));
const lookup = new WordLookup().load(path.join(DATA, 'lookup', 'lookup.json.gz')).loadCustom(path.join(DATA, 'definitions.json'));
const tile = (id, letter, value) => ({ id, letter, value });

function startedGame(settings = {}) {
  const g = new Game({ roomCode: 'TEST', dict, settings: { openingDraw: false, ...settings } });
  g.addPlayer('Alice'); g.addPlayer('Bob');
  g.start();
  return g;
}

// ───────────── dictionary lookup ─────────────
test('offline lookup data loads and defines common words with POS, examples, synonyms and pronunciation', () => {
  assert.equal(lookup.ready, true);
  const r = lookupWord(dict, lookup, 'dog');
  assert.equal(r.status, 'valid-defined');
  assert.ok(r.entries.some((e) => e.partOfSpeech === 'noun'));
  assert.ok(r.entries[0].senses[0].definition.length > 10);
  assert.ok(r.entries.flatMap((e) => e.senses).some((s) => s.examples.length));
  assert.ok(r.entries.flatMap((e) => e.senses).some((s) => s.synonyms.length));
  assert.match(r.pronunciation, /d/);
});

test('inflected forms resolve to their base word', () => {
  const r = lookupWord(dict, lookup, 'cats');
  assert.equal(r.valid, true);
  assert.equal(r.inflectionOf, 'CAT');
  assert.ok(r.entries.length > 0);
});

test('valid words without a definition stay valid; invalid words are flagged', () => {
  // ZA is valid in modern lists but absent from ENABLE1; use any playable word that WordNet does not define.
  const undefinedValid = [...dict.words].find((w) => w.length >= 3 && !lookup.lookup(w).entries.length);
  assert.ok(undefinedValid, 'expected at least one playable word with no definition');
  const r = lookupWord(dict, lookup, undefinedValid);
  assert.equal(r.status, 'valid-undefined');
  assert.equal(r.valid, true);
  const bad = lookupWord(dict, lookup, 'qzxjv');
  assert.equal(bad.status, 'invalid');
  assert.equal(bad.valid, false);
});

test('missing lookup data never changes Scrabble validity', () => {
  const empty = new WordLookup().load('/nonexistent/file.gz');
  assert.equal(empty.ready, false);
  const r = lookupWord(dict, empty, 'dog');
  assert.equal(r.valid, true);
  assert.equal(r.status, 'valid-undefined');
  const g = startedGame({ mode: 'strict' });
  g.dict = dict;
  assert.equal(g.dict.has('DOG'), true);
});

test('lookup rejects empty input and strips non-letters', () => {
  assert.ok(lookupWord(dict, lookup, '').error);
  assert.ok(lookupWord(dict, lookup, '123').error);
  assert.equal(lookupWord(dict, lookup, 'd-o-g!').word, 'DOG');
  assert.equal(lookupWord(dict, lookup, 'a'.repeat(500)).word.length, 30);
});

test('prefix suggestions come from the playable word list', () => {
  const s = dict.suggest('zyg', 5);
  assert.ok(s.length > 0 && s.every((w) => w.startsWith('ZYG') && dict.has(w)));
  assert.deepEqual(dict.suggest('1x'), []);
});

// ───────────── scoring breakdown ─────────────
test('score breakdown adds up to the word score, including multipliers', () => {
  const ev = evaluateMove(emptyBoard(), [
    { r: 7, c: 6, letter: 'C', value: 3, blank: false, tileId: 'a' },
    { r: 7, c: 7, letter: 'A', value: 1, blank: false, tileId: 'b' },
    { r: 7, c: 8, letter: 'T', value: 1, blank: false, tileId: 'c' },
  ]);
  assert.equal(ev.ok, true);
  const w = ev.words[0];
  assert.equal(w.detail.score, w.score);
  assert.equal(w.detail.letters.length, 3);
  assert.equal(w.detail.wm, 2); // centre star is a double word
  assert.equal(w.detail.sum * w.detail.wm, w.score);
  assert.equal(wordBreakdown(w.cells.map((c, i) => ({ ...c, value: w.detail.letters[i].v }))).score, w.score);
});

test('bingo bonus is recorded in history and totals correctly', () => {
  const g = startedGame({ mode: 'challenge' });
  const p = g.current();
  p.rack = 'ABRADES'.split('').map((l, i) => tile(`t${i}`, l, 1));
  g.dict = { has: () => true, define: () => null }; // validity is not what this test is about
  const placements = p.rack.map((t, i) => ({ tileId: t.id, r: 7, c: 4 + i }));
  assert.equal(g.play(p.id, placements).ok, true);
  g.tick(); g.s.pending.endsAt = 0; g.tick();
  const h = g.s.history.find((x) => x.type === 'play');
  assert.equal(h.bingoBonus, 50);
  assert.equal(h.bingo, true);
  const total = h.words[0].detail.score + 50;
  assert.equal(h.score, total);
});

// ───────────── history detail ─────────────
test('play history records cells, direction, breakdown and turn number', () => {
  const g = startedGame({ mode: 'challenge' });
  const p = g.current();
  p.rack = [tile('x1', 'A', 1), tile('x2', 'T', 1)];
  g.dict = { has: () => true, define: () => null };
  g.play(p.id, [{ tileId: 'x1', r: 7, c: 7 }, { tileId: 'x2', r: 7, c: 8 }]);
  g.s.pending.endsAt = 0; g.tick();
  const h = g.s.history[0];
  assert.equal(h.i, 1);
  assert.equal(h.words[0].word, 'AT');
  assert.deepEqual(h.words[0].cells, [[7, 7], [7, 8]]);
  assert.equal(h.words[0].dir, 'H');
  assert.ok(h.words[0].detail.letters.length === 2);
  assert.equal(g.s.lastMove.i, 1);
});

test('end of game keeps a compact match history', () => {
  const g = startedGame();
  g.pass(g.current().id);
  g.forceEnd();
  assert.ok(Array.isArray(g.s.end.matchHistory));
  assert.equal(g.s.end.matchHistory[0].type, 'pass');
});

// ───────────── board word discovery (shared by host + phones) ─────────────
test('wordsAt returns both words at an intersection and highlights every tile', () => {
  const b = emptyBoard();
  const put = (r, c, letter) => { b[r][c] = { letter, value: 1, blank: false, n: 1 }; };
  'CAT'.split('').forEach((l, i) => put(7, 6 + i, l)); // across
  put(6, 7, 'H'); put(8, 7, 'T'); // H-A-T down through A
  const w = wordsAt(b, 7, 7);
  assert.deepEqual(w.map((x) => `${x.dir}:${x.word}`), ['H:CAT', 'V:HAT']);
  assert.equal(w[0].cells.length, 3);
  assert.deepEqual(wordsAt(b, 7, 6).map((x) => x.word), ['CAT']);
  assert.deepEqual(wordsAt(b, 0, 0), []);
});

test('wordsAt returns a lone tile as a one-letter word', () => {
  const b = emptyBoard();
  b[7][7] = { letter: 'A', value: 1, blank: false, n: 1 };
  assert.deepEqual(wordsAt(b, 7, 7).map((x) => x.word), ['A']);
});

// ───────────── host controls ─────────────
test('host skip passes the current turn and is recorded; refuses while paused', () => {
  const g = startedGame();
  const first = g.current().id;
  g.setPaused(true);
  assert.ok(g.hostSkip().error);
  g.setPaused(false);
  assert.equal(g.hostSkip().ok, true);
  assert.notEqual(g.current().id, first);
  assert.equal(g.s.history.at(-1).type, 'skip');
});

// ───────────── reconnect ─────────────
test('reconnecting with the token restores the same seat (no duplicate players)', () => {
  const g = startedGame();
  const a = g.players[0];
  g.setConnected(a.id, false);
  const again = g.reconnect(a.id, a.token);
  assert.equal(again.id, a.id);
  assert.equal(g.players.length, 2);
  assert.equal(g.reconnect(a.id, 'wrong-token'), null);
});

test('a disconnected current player does not lose their turn inside the grace window', () => {
  const g = startedGame({ timer: 'turn', turnSeconds: 60 });
  const cur = g.current();
  g.s.turnDeadline = Date.now() + 2000;
  g.setConnected(cur.id, false);
  g.s.offlineSince = Date.now() - 5000;     // offline for 5 s…
  g.s.turnDeadline = Date.now() - 1000;     // …and the nominal deadline has passed
  assert.equal(g.tick(), false);            // frozen: no auto-pass
  assert.equal(g.current().id, cur.id);
  assert.ok(g.holdInfo());
  g.reconnect(cur.id, cur.token);           // coming back credits the offline time
  assert.ok(g.s.turnDeadline > Date.now() - 1000);
  assert.equal(g.holdInfo(), null);
});

test('grace is capped: a player offline for too long still times out', () => {
  const g = startedGame({ timer: 'turn', turnSeconds: 60 });
  const cur = g.current();
  g.setConnected(cur.id, false);
  g.s.offlineSince = Date.now() - (RECONNECT_GRACE_MS + 5000);
  g.s.turnDeadline = Date.now() - 2 * RECONNECT_GRACE_MS; // even with the capped credit the deadline is long gone
  assert.equal(g.tick(), true);
  assert.notEqual(g.current().id, cur.id);
  assert.equal(g.s.history.at(-1).type, 'timeout');
});

test('publicState exposes turn timing and never leaks racks or the bag', () => {
  const g = startedGame();
  const st = g.publicState();
  assert.ok('turnStartedAt' in st && 'hold' in st);
  const json = JSON.stringify(st);
  assert.ok(!json.includes('"bag"') && !json.includes('"rack"'));
});

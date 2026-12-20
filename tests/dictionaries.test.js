import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DictionaryManager, parseWordList } from '../server/dictionaryManager.js';
import { WordLookup, lookupWord } from '../server/wordLookup.js';
import { generateMoves } from '../server/botAI.js';
import { Game } from '../server/gameEngine.js';
import { emptyBoard } from '../shared/boardConfig.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dict-'));
const mk = (dir) => new DictionaryManager({ dir: path.join(dir, 'dictionaries'), houseFile: path.join(dir, 'custom-words.txt') });

// Synthetic ~280k-word lexicon (deterministic) for memory/speed checks; NOT a Scrabble list.
function bigList(n = 280000) {
  let x = 12345; const rnd = () => { x = (x + 0x6d2b79f5) | 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const set = new Set(['QI', 'ZA', 'OK', 'EW', 'EMOJI', 'SELFIE', 'COLOUR', 'CAT', 'CATS', 'ACT', 'TAC']);
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  while (set.size < n) { let w = ''; for (let i = 3 + Math.floor(rnd() * 8); i > 0; i--) w += A[Math.floor(rnd() * 26)]; set.add(w); }
  return [...set];
}

test('parseWordList sanitises plain lists and Zyzzyva exports with definitions', () => {
  const r = parseWordList('aa\tlava n. rough\nBAB  a thing\nx\nthisiswaytoolongtobevalid\nco-op\nqi\nqi\n# comment\n\nZA pizza\n');
  assert.deepEqual(r.words, ['AA', 'BAB', 'QI', 'ZA']);
  assert.equal(r.defs.AA, 'lava n. rough');
  assert.equal(r.defs.ZA, 'pizza');
  assert.equal(r.defs.QI, undefined);
});

test('import creates a lexicon, extracts definitions, lists names and counts, and is idempotent', () => {
  const d = tmp(); const m = mk(d);
  assert.deepEqual(m.list(), []);
  const text = bigList(1500).map((w) => `${w}\tdef of ${w.toLowerCase()}`).join('\n');
  const r = m.importText({ name: 'CSW24', text });
  assert.equal(r.id, 'csw24');
  assert.equal(r.count, 1500);
  assert.equal(r.definitions, 1500);
  assert.equal(m.defaultId, 'csw24');          // a Collins lexicon becomes the default over ENABLE1
  m.importText({ name: 'ENABLE1', text: bigList(1200).join('\n') });
  assert.deepEqual(m.list().map((x) => x.id), ['csw24', 'enable1']);
  assert.equal(m.list()[0].name, 'CSW24');
  assert.equal(m.importText({ name: 'ENABLE1', text: bigList(1200).join('\n') }).count, 1200);
  assert.equal(m.list().length, 2);
  assert.ok(m.importText({ name: '', text: 'x' }).error);
  assert.ok(m.importText({ name: 'tiny', text: 'AB\nCD' }).error);
  const dict = m.get('csw24');
  assert.equal(dict.has('QI'), true);
  assert.match(dict.definitions.QI, /def of qi/);
  // the lexicon files live only inside the target directory
  assert.ok(fs.readdirSync(path.join(d, 'dictionaries')).every((f) => /^(csw24|enable1)\./.test(f)));
});

test('switching lexicons changes validity; modern words pass in a Collins-style list', () => {
  const m = mk(tmp());
  m.importText({ name: 'old', text: bigList(1100).filter((w) => !['QI', 'ZA', 'OK', 'EW', 'EMOJI', 'SELFIE', 'COLOUR'].includes(w)).join('\n') });
  m.importText({ name: 'csw24', text: bigList(1100).join('\n') });
  const modern = ['QI', 'ZA', 'OK', 'EW', 'EMOJI', 'SELFIE', 'COLOUR'];
  assert.ok(modern.every((w) => m.get('csw24').has(w)));
  assert.ok(modern.every((w) => !m.get('old').has(w)));
  assert.equal(m.get('does-not-exist').lexiconId, 'csw24'); // unknown ids fall back to the default
});

test('~280k-word lexicon: DAWG builds quickly and bot move generation stays fast', () => {
  const m = mk(tmp());
  const t0 = Date.now();
  m.importText({ name: 'big', text: bigList().join('\n'), minWords: 1000 });
  const dict = m.get('big', false);
  const built = Date.now() - t0;
  assert.ok(dict.size >= 280000);
  assert.ok(built < 15000, `import+build took ${built} ms`);
  assert.ok(dict.nodeCount < dict.size * 3);
  for (const w of ['CAT', 'QI', 'COLOUR']) assert.equal(dict.has(w), true);
  const board = emptyBoard();
  const rack = 'CATSQIE'.split('').map((l, i) => ({ id: `t${i}`, letter: l, value: 1 }));
  board[7][7] = { letter: 'A', value: 1, blank: false };
  const t1 = Date.now();
  const moves = generateMoves(board, rack, dict, { timeLimitMs: 2500 });
  assert.ok(Date.now() - t1 < 3000);
  assert.ok(moves.length > 0);
  assert.ok(moves.every((mv) => mv.words.every((w) => dict.has(w.word))));
});

test('house words hot-reload, persist, merge with definitions, and can be removed', () => {
  const d = tmp(); const m = mk(d);
  m.importText({ name: 'base', text: bigList(1100).join('\n') });
  assert.equal(m.get('base').has('ZORPLE'), false);
  assert.equal(m.get('base', false).has('ZORPLE'), false);
  assert.ok(m.addHouse('1x').error);
  assert.equal(m.addHouse('zorple', 'a made-up word\twith tab').ok, true);
  const hot = m.get('base');                       // no restart: next get() sees it
  assert.equal(hot.has('ZORPLE'), true);
  assert.match(hot.definitions.ZORPLE, /made-up word/);
  assert.equal(m.get('base', false).has('ZORPLE'), false); // toggle off = lexicon only
  assert.equal(fs.readFileSync(path.join(d, 'custom-words.txt'), 'utf8').startsWith('ZORPLE\t'), true);
  assert.equal(mk(d).get('base').has('ZORPLE'), true); // survives restart
  assert.equal(m.removeHouse('ZORPLE').ok, true);
  assert.equal(m.get('base').has('ZORPLE'), false);
  assert.ok(m.removeHouse('ZORPLE').error);
});

test('lookup falls back to lexicon definitions when WordNet has none; validity is unaffected', () => {
  const m = mk(tmp());
  m.importText({ name: 'base', text: ['ZZYZXA\tan imaginary place', ...bigList(1100)].join('\n') });
  const dict = m.get('base');
  const r = lookupWord(dict, new WordLookup().load('/nonexistent'), 'zzyzxa');
  assert.equal(r.status, 'valid-defined');
  assert.equal(r.source, 'dictionary');
  assert.equal(r.entries[0].senses[0].definition, 'an imaginary place');
  assert.equal(lookupWord(dict, new WordLookup(), 'zzyzxb').status, 'invalid');
});

test('seat reclaim: name + 4-digit code restores the same seat and rotates the old token', () => {
  const m = mk(tmp()); m.importText({ name: 'base', text: bigList(1100).join('\n') });
  const g = new Game({ roomCode: 'ABCD', dict: m.get('base'), settings: { openingDraw: false } });
  const a = g.addPlayer('Alice').player; g.addPlayer('Bob');
  assert.match(a.recoveryCode, /^\d{4}$/);
  const oldToken = a.token;
  assert.ok(g.reclaimSeat('alice', a.recoveryCode).error);    // still connected → refused
  g.setConnected(a.id, false);
  assert.ok(g.reclaimSeat('Alice', '0000' === a.recoveryCode ? '1111' : '0000').error);
  const r = g.reclaimSeat('ALICE', a.recoveryCode);
  assert.equal(r.player.id, a.id);
  assert.notEqual(r.player.token, oldToken);
  assert.equal(g.reconnect(a.id, oldToken), null);
  assert.equal(g.players?.length ?? g.s.players.length, 2);
  assert.ok(!JSON.stringify(g.publicState()).includes('recoveryCode'));
});

test('tile tracker counts remaining tiles from the board and respects tileInfo', () => {
  const m = mk(tmp()); m.importText({ name: 'base', text: bigList(1100).join('\n') });
  const g = new Game({ roomCode: 'ABCD', dict: m.get('base'), settings: { openingDraw: false } });
  assert.equal(g.publicState().remaining.E, 12);
  g.s.board[7][7] = { letter: 'E', value: 1, blank: false };
  g.s.board[7][8] = { letter: 'X', value: 8, blank: true };
  const st = g.publicState();
  assert.equal(st.remaining.E, 11);
  assert.equal(st.remaining['?'], 1);
  g.updateSettings({ tileInfo: 'count' });
  assert.equal(g.publicState().remaining, null);
});

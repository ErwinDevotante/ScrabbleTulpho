import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Dictionary } from '../server/dictionaryTrie.js';
import { Game } from '../server/gameEngine.js';
import { emptyBoard } from '../shared/boardConfig.js';
import { evaluateMove } from '../shared/scoring.js';

function smallDictionary() {
  const d = new Dictionary();
  d.build(['A', 'I', 'AT', 'CAT', 'DOG']);
  return d;
}

test('dictionary loader accepts valid one-letter words', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrabble-dict-'));
  const file = path.join(dir, 'words.txt');
  try {
    fs.writeFileSync(file, 'A\nI\nAT\nTOO-LONG-INVALID\n');
    const d = new Dictionary().loadFile(file);
    assert.equal(d.has('A'), true);
    assert.equal(d.has('I'), true);
    assert.equal(d.has('AT'), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a one-tile opening move covering the center is evaluated', () => {
  const ev = evaluateMove(emptyBoard(), [{ r: 7, c: 7, letter: 'A', value: 1, blank: false, tileId: 't1' }]);
  assert.equal(ev.ok, true, ev.error);
  assert.equal(ev.words[0].word, 'A');
});

test('kicking during opening draw cannot leave a one-player draw', () => {
  const g = new Game({ roomCode: 'TEST', dict: smallDictionary(), settings: { openingDraw: true } });
  const a = g.addPlayer('Alice').player;
  const b = g.addPlayer('Bob').player;
  g.start();
  assert.equal(g.s.phase, 'draw');
  assert.equal(g.kick(b.id).ok, true);
  assert.equal(g.s.players.length, 1);
  assert.equal(g.s.phase, 'ended');
  assert.equal(g.s.draw, null);
  assert.ok(g.s.end);
  assert.ok(a);
});

test('malformed placement objects are rejected without throwing', () => {
  const g = new Game({ roomCode: 'TEST', dict: smallDictionary(), settings: { openingDraw: false } });
  g.addPlayer('Alice');
  g.addPlayer('Bob');
  g.start();
  const result = g.play(g.current().id, [null]);
  assert.match(result.error, /Invalid tile placement/);
});

test('ending by kick during a challenge reverts tentative board tiles', () => {
  const g = new Game({ roomCode: 'TEST', dict: smallDictionary(), settings: { openingDraw: false, mode: 'challenge' } });
  const a = g.addPlayer('Alice').player;
  const b = g.addPlayer('Bob').player;
  g.start();
  const active = g.current();
  active.rack = [{ id: 'only-tile', letter: 'A', value: 1 }];
  const play = g.play(active.id, [{ r: 7, c: 7, tileId: 'only-tile' }]);
  assert.equal(play.ok, true);
  assert.equal(g.s.phase, 'challenge');
  assert.ok(g.s.board[7][7]);
  const other = g.players.find((p) => p.id !== active.id);
  assert.equal(g.kick(other.id).ok, true);
  assert.equal(g.s.phase, 'ended');
  assert.equal(g.s.pending, null);
  assert.equal(g.s.board[7][7], null);
  assert.equal(g.s.end.standings.find((p) => p.id === active.id).pre, 0);
  assert.ok(a && b);
});

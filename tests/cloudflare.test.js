import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/gameEngine.js';
import { FlatDictionary, buildFlatDawg, parseWordList, shardDefs } from '../worker/flatDawg.js';

const WORDS = ['AT', 'CAB', 'CABS', 'CAT', 'CATS', 'DOG', 'DOGS', 'SCAT', 'TAB', 'TABS'];
const dict = () => new FlatDictionary(buildFlatDawg(WORDS));
function game(settings = {}, bots = 0) {
  const g = new Game({ roomCode: 'TEST', dict: dict(), settings: { openingDraw: false, ...settings } });
  g.onAnalyze = () => {};
  g.addPlayer('Alice');
  if (bots) for (let i = 0; i < bots; i++) g.addBot('hard'); else g.addPlayer('Bob');
  return g;
}

test('flat DAWG holds exactly the words it was built from', () => {
  const d = dict();
  for (const w of WORDS) assert.equal(d.has(w), true, w);
  for (const w of ['CA', 'CABSS', 'DO', 'S', 'SCATS', 'ATS']) assert.equal(d.has(w), false, w);
  assert.deepEqual(d.suggest('CA'), ['CAB', 'CABS', 'CAT', 'CATS']);
  assert.equal(new FlatDictionary(buildFlatDawg([])).has('AT'), false);
});

test('definitions are sharded by the first two letters', () => {
  const { defs } = parseWordList('CAT\ta feline\r\nCAB\ta taxi\nDOG\ta canine\n');
  const s = shardDefs(defs);
  assert.deepEqual([...s.keys()].sort(), ['CA', 'DO']);
  assert.equal(s.get('CA').CAT, 'a feline');
});

test('waking from hibernation keeps the turn timer, chess clock and challenge window', () => {
  const g = game({ timer: 'turn', turnSeconds: 60 });
  g.start();
  g.s.turnStartedAt -= 70000; g.s.turnDeadline -= 70000;
  const back = Game.fromJSON(JSON.parse(JSON.stringify(g.toJSON())), dict(), { resume: true });
  assert.equal(back.s.turnDeadline, g.s.turnDeadline);
  assert.ok(back.players.every((p) => p.connected));
  assert.equal(back.tick(), true);
  assert.equal(back.s.history.at(-1).type, 'timeout');

  const c = game({ timer: 'chess', chessMinutes: 10 });
  c.start();
  c.s.turnStartedAt -= 30000;
  const id = c.current().id;
  const cb = Game.fromJSON(JSON.parse(JSON.stringify(c.toJSON())), dict(), { resume: true });
  cb.pass(id);
  assert.ok(cb.player(id).clockMs <= 570000);
});

test('undo goes back to the last human turn, not just the bot reply', () => {
  const g = game({}, 2);
  g.start();
  while (g.current().isBot) g.botTurn();
  const human = g.current().id, before = g.s.history.length, rack = JSON.stringify(g.current().rack);
  g.pass(human);
  while (g.current().isBot) g.botTurn();
  assert.equal(g.undo().ok, true);
  assert.equal(g.current().id, human);
  assert.equal(g.s.history.length, before);
  assert.equal(JSON.stringify(g.current().rack), rack);
});

test('kicking after the game ended does not change the final scores', () => {
  const g = game();
  g.start(); g.forceEnd();
  const [a, b] = g.players; const score = a.score;
  g.kick(b.id);
  assert.equal(a.score, score);
});

test('a kicked player passes the turn on, honouring a lost turn', () => {
  const g = game(); g.addPlayer('Cara'); g.start();
  const [x, y, z] = g.players;
  y.skipNext = true;
  g.kick(x.id);
  assert.equal(g.current().id, z.id);
  assert.equal(y.skipNext, false);
});

test('a human can reclaim a seat that a bot was minding', () => {
  const g = game(); g.start();
  const p = g.players[0];
  g.takeOver(p.id);
  assert.equal(p.isBot, true);
  assert.equal(g.reconnect(p.id, 'wrong'), null);
  assert.equal(g.reconnect(p.id, p.token), p);
  assert.equal(p.isBot, false);
});

test('live check reports invalid words only in strict mode and only on your turn', () => {
  const g = game(); g.start();
  const p = g.current();
  p.rack = [{ id: 'a', letter: 'C', value: 3 }, { id: 'b', letter: 'A', value: 1 }, { id: 'c', letter: 'T', value: 1 }];
  const put = (ids) => ids.map((tileId, i) => ({ tileId, r: 7, c: 7 + i }));
  assert.deepEqual(g.checkPlay(p.id, put(['a', 'b', 'c'])).invalid, []);
  assert.deepEqual(g.checkPlay(p.id, put(['c', 'a'])).invalid, ['TC']);
  assert.ok(g.checkPlay(g.players.find((x) => x !== p).id, put(['a', 'b'])).error);
  g.s.settings.mode = 'challenge';
  assert.ok(g.checkPlay(p.id, put(['a', 'b', 'c'])).error);
  assert.equal(p.rack.length, 3);
});

test('hidden tile info does not leak the bag count', () => {
  const g = game({ tileInfo: 'hidden' }); g.start();
  assert.equal(g.publicState().bagCount, null);
  assert.equal(g.publicState().canExchange, true);
});

test('rematch keeps the players and starts a fresh game', () => {
  const g = game(); g.start();
  assert.ok(g.rematch().error);
  g.forceEnd();
  assert.equal(g.rematch().ok, true);
  assert.equal(g.s.phase, 'playing');
  assert.deepEqual(g.players.map((p) => p.score), [0, 0]);
  assert.equal(g.s.history.length, 0);
});

test('a true tie names every winner', () => {
  const g = game(); g.start();
  for (const p of g.players) { p.score = 50; p.rack = []; }
  g.endGame('host', null);
  assert.equal(g.s.end.winnerIds.length, 2);
});

test('six-player switch: off seats 4, on seats 6, and cannot strand anyone', () => {
  const g = new Game({ roomCode: 'TEST', dict: dict(), settings: { openingDraw: false } });
  for (let i = 0; i < 4; i++) assert.ok(g.addPlayer(`P${i}`).player);
  assert.match(g.addPlayer('P4').error, /4 players/);
  g.updateSettings({ sixPlayers: true });
  assert.ok(g.addPlayer('P4').player);
  assert.ok(g.addBot('hard').player);
  assert.match(g.addPlayer('P6').error, /6 players/);
  g.updateSettings({ sixPlayers: false });
  assert.equal(g.publicState().maxPlayers, 6);
  g.start();
  assert.equal(g.s.bag.length, 58);
  g.s.players.forEach((p) => { p.isBot = false; });
  for (let i = 0; i < 11; i++) g.pass(g.current().id);
  assert.equal(g.s.phase, 'playing');
  g.pass(g.current().id);
  assert.equal(g.s.phase, 'ended');
  assert.equal(g.s.end.scorelessLimit, 12);
});

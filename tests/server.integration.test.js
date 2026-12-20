// Spawns the real server and exercises HTTP lookup, LAN sync (player vs spectator) and seat takeover over sockets.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3200 + Math.floor(Math.random() * 500);
const URL = `http://127.0.0.1:${PORT}`;
let proc; let tmp;
const sockets = [];

const connect = () => new Promise((res, rej) => {
  const s = io(URL, { transports: ['websocket'], reconnection: false });
  sockets.push(s);
  s.once('connect', () => res(s)); s.once('connect_error', rej);
});
const call = (s, ev, arg) => new Promise((res) => s.timeout(4000).emit(ev, arg, (err, r) => res(err ? { error: 'timeout' } : r)));
const nextState = (s, pred = () => true) => new Promise((res) => { const f = (st) => { if (pred(st)) { s.off('state', f); res(st); } }; s.on('state', f); });

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scrabble-it-'));
  proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), BIND: '127.0.0.1', SAVE_FILE: path.join(tmp, 'save.json') } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('server did not start')), 20000);
    proc.stdout.on('data', (d) => { if (String(d).includes('SCRABBLE LAN is running')) { clearTimeout(t); res(); } });
    proc.on('exit', (c) => rej(new Error(`server exited ${c}`)));
  });
});
after(() => { sockets.forEach((s) => s.close()); proc?.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('HTTP lookup distinguishes defined, undefined-but-valid and invalid words and rejects empty input', async () => {
  const get = async (q) => { const r = await fetch(`${URL}/api/lookup?word=${encodeURIComponent(q)}`); return { status: r.status, body: await r.json() }; };
  const dog = await get('dog');
  assert.equal(dog.body.status, 'valid-defined');
  assert.ok(dog.body.entries[0].senses.length);
  assert.equal((await get('qzxjv')).body.status, 'invalid');
  assert.equal((await get('')).status, 400);
  assert.equal((await get('<script>')).body.word, 'SCRIPT');
});

test('player, host and spectator receive the same public state; stale devices cannot act after a seat takeover', async () => {
  const host = await connect();
  const { roomCode } = await call(host, 'host:create', {});
  assert.match(roomCode, /^[A-Z]{4}$/);
  const p1 = await connect(); const p2 = await connect(); const spec = await connect();
  const j1 = await call(p1, 'player:join', { roomCode, name: 'Ann' });
  await call(p2, 'player:join', { roomCode, name: 'Ben' });
  assert.ok(j1.reconnectToken);
  assert.ok((await call(spec, 'spectate', { roomCode })).ok);
  assert.equal((await call(p1, 'player:join', { roomCode, name: { bad: true }, playerId: 42 })).error?.length > 0, true); // malformed input is rejected, not thrown

  await call(host, 'host:settings', { openingDraw: false });
  const specState = nextState(spec, (s) => s.phase === 'playing');
  assert.ok(!(await call(host, 'host:start', {})).error);
  const a = await specState;
  assert.equal(a.players.length, 2);

  // A second device claims Ann's seat with her token → the first device must be refused.
  const p1b = await connect();
  const again = await call(p1b, 'player:join', { roomCode, name: 'Ann', playerId: j1.playerId, reconnectToken: j1.reconnectToken });
  assert.equal(again.playerId, j1.playerId);
  const stale = await call(p1, 'player:pass', {});
  assert.match(stale.error, /another device/);

  // Skip via host: spectator sees history update at the same time as the host.
  const hostSees = nextState(host, (s) => s.history.length === 1);
  const specSees = nextState(spec, (s) => s.history.length === 1);
  assert.ok(!(await call(host, 'host:skip', {})).error);
  const [h, s] = await Promise.all([hostSees, specSees]);
  assert.deepEqual(h.history, s.history);
  assert.equal(h.history[0].type, 'skip');
  assert.equal(h.currentPlayerId, s.currentPlayerId);
  assert.equal(new Set(h.players.map((p) => p.name)).size, 2); // still two seats, no duplicates

  // Non-host sockets cannot use host actions.
  assert.match((await call(p1b, 'host:skip', {})).error, /Not the host/);
});

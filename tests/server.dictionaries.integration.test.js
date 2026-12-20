// Real server: lexicon import over HTTP, lobby dictionary switching, house words, host-only events, seat recovery.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3700 + Math.floor(Math.random() * 300);
const URL = `http://127.0.0.1:${PORT}`;
let proc, tmp; const sockets = [];
const connect = () => new Promise((res, rej) => { const s = io(URL, { transports: ['websocket'], reconnection: false }); sockets.push(s); s.once('connect', () => res(s)); s.once('connect_error', rej); });
const call = (s, ev, arg) => new Promise((res) => s.timeout(5000).emit(ev, arg, (e, r) => res(e ? { error: 'timeout' } : r)));
const once = (s, ev, pred = () => true) => new Promise((res) => { const f = (x) => { if (pred(x)) { s.off(ev, f); res(x); } }; s.on(ev, f); });
const letters = (i) => { let w = ''; do { w = String.fromCharCode(65 + (i % 26)) + w; i = Math.floor(i / 26); } while (i > 0); return `XQ${w}`; };
const words = (n) => [...new Set(['QI', 'ZA', 'EMOJI', ...Array.from({ length: n }, (_, i) => letters(i))])];

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scrabble-dict-'));
  fs.mkdirSync(path.join(tmp, 'dicts'));
  for (const f of ['enable1.txt', 'enable1.meta.json']) fs.copyFileSync(path.join(ROOT, 'data', 'dictionaries', f), path.join(tmp, 'dicts', f));
  proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), BIND: '127.0.0.1', SAVE_FILE: path.join(tmp, 'save.json'), DICT_DIR: path.join(tmp, 'dicts'), HOUSE_FILE: path.join(tmp, 'house.txt') } });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('no start')), 20000); proc.stdout.on('data', (d) => { if (String(d).includes('is running')) { clearTimeout(t); res(); } }); });
});
after(() => { sockets.forEach((s) => s.close()); proc?.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('host imports a Collins-style lexicon over HTTP; it is activated and listed; non-hosts are refused', async () => {
  const host = await connect();
  const { roomCode, hostToken } = await call(host, 'host:create', {});
  const text = words(1500).map((w) => `${w}\tdefinition of ${w.toLowerCase()}`).join('\n');
  const post = (headers) => fetch(`${URL}/api/dictionaries/import`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ name: 'CSW24', text }) });
  assert.equal((await post({ 'x-room': roomCode, 'x-host-token': 'wrong' })).status, 403);
  const st = once(host, 'state', (s) => s.settings.dictionary === 'csw24');
  const r = await post({ 'x-room': roomCode, 'x-host-token': hostToken });
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.count, 1503);
  assert.equal(body.activated, true);
  const state = await st;
  assert.ok(state.dictionaries.some((d) => d.id === 'csw24' && d.count === 1503 && d.name === 'CSW24'));
  assert.ok(state.dictionaries.some((d) => d.id === 'enable1'));
  // lookup uses the room's lexicon: QI is valid here and its definition comes from the imported file
  const q = await (await fetch(`${URL}/api/lookup?word=emoji&room=${roomCode}`)).json();
  assert.equal(q.valid, true);
  assert.ok(q.entries.length > 0);
  const other = await (await fetch(`${URL}/api/lookup?word=emoji`)).json(); // default lexicon = newest csw*
  assert.equal(other.valid, true);
  // switch back to ENABLE1 before the game: EMOJI is not an ENABLE1 word
  assert.ok(!(await call(host, 'host:settings', { dictionary: 'enable1' })).error);
  assert.equal((await (await fetch(`${URL}/api/lookup?word=emoji&room=${roomCode}`)).json()).valid, false);
  assert.match((await call(host, 'host:settings', { dictionary: 'nope' })).error, /Unknown/);
});

test('house words: add → valid immediately (hot reload); remove; non-host refused', async () => {
  const host = await connect();
  const { roomCode } = await call(host, 'host:create', { dictionary: 'enable1' });
  const guest = await connect();
  await call(guest, 'spectate', { roomCode });
  assert.match((await call(guest, 'host:house', { op: 'add', word: 'blorp' })).error, /Not the host/);
  const v = async () => (await (await fetch(`${URL}/api/lookup?word=blorp&room=${roomCode}`)).json());
  assert.equal((await v()).valid, false);
  const add = await call(host, 'host:house', { op: 'add', words: ['blorp'], definition: 'a house word' });
  assert.deepEqual(add.added, ['BLORP']);
  const after = await v();
  assert.equal(after.valid, true);
  assert.equal(after.source, 'dictionary');
  assert.equal(after.entries[0].senses[0].definition, 'a house word');
  assert.match(fs.readFileSync(path.join(tmp, 'house.txt'), 'utf8'), /^BLORP\ta house word/m);
  await call(host, 'host:settings', { houseWords: false });
  assert.equal((await v()).valid, false);
  await call(host, 'host:settings', { houseWords: true });
  assert.equal((await call(host, 'host:house', { op: 'remove', word: 'BLORP' })).words.length, 0);
  assert.equal((await v()).valid, false);
});

test('seat recovery: code shown only to the host; name + code reclaims a disconnected seat; guesses are throttled', async () => {
  const host = await connect();
  let seats; host.on('host:seats', (s) => { seats = s; });
  const { roomCode } = await call(host, 'host:create', {});
  const p1 = await connect();
  const j = await call(p1, 'player:join', { roomCode, name: 'Ann' });
  await new Promise((r) => setTimeout(r, 200));
  const code = seats.find((s) => s.id === j.playerId).code;
  assert.match(code, /^\d{4}$/);
  const watcher = await connect(); const seen = []; watcher.on('state', (s) => seen.push(JSON.stringify(s)));
  await call(watcher, 'spectate', { roomCode });
  await call(host, 'host:settings', { openingDraw: false });
  p1.close(); await new Promise((r) => setTimeout(r, 300));
  assert.ok(seen.every((s) => !s.includes(code) || !s.includes('recovery')));
  const p1b = await connect();
  const back = await call(p1b, 'player:join', { roomCode, name: 'ann', recoveryCode: code });
  assert.equal(back.playerId, j.playerId);
  assert.notEqual(back.reconnectToken, j.reconnectToken);
  assert.equal(seats.length, 1); // no duplicate seat
  // throttle: 5 wrong guesses lock the room's recovery for a minute
  p1b.close(); await new Promise((r) => setTimeout(r, 300));
  const bad = code === '0000' ? '1111' : '0000';
  for (let i = 0; i < 5; i++) assert.ok((await call(await connect(), 'player:join', { roomCode, name: 'Ann', recoveryCode: bad })).error);
  assert.match((await call(await connect(), 'player:join', { roomCode, name: 'Ann', recoveryCode: code })).error, /Too many/);
});

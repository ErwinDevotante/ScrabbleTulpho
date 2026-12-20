// Single-port LAN server: Express (static client + QR API) + Socket.IO (game).
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { DictionaryManager } from './dictionaryManager.js';
import { Game } from './gameEngine.js';
import { WordLookup, lookupWord } from './wordLookup.js';
import { getLanAddresses, getBestLanIp } from './networkUtils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const DIST = path.join(ROOT, 'dist');
const SAVE = process.env.SAVE_FILE || path.join(DATA, 'savegame.json');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.BIND || '0.0.0.0';
const BOT_DELAY = process.env.BOT_DELAY_MS ? Number(process.env.BOT_DELAY_MS) : null;

// ───────────── dictionary ─────────────
const t0 = Date.now();
const dictionaries = new DictionaryManager({ dir: process.env.DICT_DIR || path.join(DATA, 'dictionaries'), legacyFile: path.join(DATA, 'dictionary.txt'), houseFile: process.env.HOUSE_FILE || path.join(DATA, 'custom-words.txt') });
const dictFor = (settings) => dictionaries.get(settings?.dictionary || dictionaries.defaultId, settings?.houseWords !== false);
const dict = dictionaries.get(dictionaries.defaultId);
console.log(`  Dictionaries: ${dictionaries.list().map((d) => `${d.name} (${d.count.toLocaleString()})`).join(', ') || 'none'}; default ${dictionaries.defaultId}, ${dict.size.toLocaleString()} words incl. ${dictionaries.house.size} house, DAWG ${dict.nodeCount.toLocaleString()} nodes (${Date.now() - t0} ms)`);
const lookup = new WordLookup().load(path.join(DATA, 'lookup', 'lookup.json.gz')).loadCustom(path.join(DATA, 'definitions.json'));
if (lookup.ready) console.log(`  Lookup: ${Object.keys(lookup.index).length.toLocaleString()} searchable words (offline, WordNet + CMUdict) (${Date.now() - t0} ms total)`);
if (dict.size < 1000) console.log('  ! Small or missing dictionary. Run "npm run fetch-dictionary" or import one from the lobby.');

// ───────────── rooms ─────────────
/** code -> { game, sockets: Map<playerId, socketId>, botTimer, drawTimer, challengeKey } */
const rooms = new Map();
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function newCode() {
  let c;
  do c = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
  while (rooms.has(c));
  return c;
}

function wire(room) {
  const code = room.game.s.roomCode;
  room.game.fx = (type, data) => io.to(`room:${code}`).emit('fx', { type, ...data });
  room.game.changed = () => broadcast(room);
}

function makeRoom(game) {
  const room = { game, sockets: new Map(), hostSockets: new Set(), botTimer: null, drawTimer: null, challengeKey: null };
  wire(room);
  rooms.set(game.s.roomCode, room);
  return room;
}

// ───────────── persistence ─────────────
let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA, { recursive: true });
      const cutoff = Date.now() - 12 * 3600e3;
      const out = [...rooms.values()].map((r) => r.game.toJSON())
        .filter((g) => g.players.length && !(g.phase === 'ended' && g.end?.endedAt < cutoff));
      fs.writeFileSync(SAVE + '.tmp', JSON.stringify({ savedAt: Date.now(), rooms: out }));
      fs.renameSync(SAVE + '.tmp', SAVE);
    } catch (e) { console.warn('  ! Save failed:', e.message); }
  }, 400);
}
function loadSaves() {
  try {
    if (!fs.existsSync(SAVE)) return;
    const { rooms: list } = JSON.parse(fs.readFileSync(SAVE, 'utf8'));
    for (const g of list || []) { const game = Game.fromJSON(g, dict); syncDict(game); makeRoom(game); }
    if (rooms.size) console.log(`  Resumed ${rooms.size} saved room(s): ${[...rooms.keys()].join(', ')}`);
  } catch (e) { console.warn('  ! Could not load savegame.json:', e.message); }
}

// ───────────── broadcasting ─────────────
/** Public state plus the lobby-facing dictionary list (cheap; lexicons are only built when used). */
function stateOf(g) {
  return { ...g.publicState(), dictionaries: dictionaries.list(), houseCount: dictionaries.house.size, dictionaryName: dictionaries.index.get(dictionaries.resolveId(g.s.settings.dictionary))?.name || null };
}
const syncDict = (g) => { g.dict = dictFor(g.s.settings); };
function broadcast(room) {
  const g = room.game;
  const code = g.s.roomCode;
  io.to(`room:${code}`).emit('state', stateOf(g));
  for (const [pid, sid] of room.sockets) {
    const priv = g.privateState(pid);
    if (priv) io.to(sid).emit('private', priv);
  }
  if (room.hostSockets.size) {
    const seats = g.s.players.filter((p) => !p.isBot).map((p) => ({ id: p.id, name: p.name, code: p.recoveryCode, connected: p.connected }));
    for (const sid of room.hostSockets) io.to(sid).emit('host:seats', seats);
  }
  scheduleAutomation(room);
  scheduleSave();
}

function botDelay(min, max) {
  return BOT_DELAY ?? min + Math.random() * (max - min);
}

function scheduleAutomation(room) {
  const g = room.game;
  const s = g.s;
  // opening draw: bots draw, then resolve
  if (s.phase === 'draw' && s.draw) {
    for (const id of s.draw.eligible) {
      const p = g.player(id);
      if (p?.isBot && !s.draw.results[id] && !p._drawing) {
        p._drawing = true;
        setTimeout(() => { delete p._drawing; g.drawOpening(id); broadcast(room); }, botDelay(500, 1200));
      }
    }
    if (s.draw.complete && !room.drawTimer) {
      room.drawTimer = setTimeout(() => { room.drawTimer = null; g.resolveDraw(); broadcast(room); }, BOT_DELAY ?? 2600);
    }
  }
  // bot turn
  const cur = g.current();
  if (s.phase === 'playing' && !s.paused && cur?.isBot && !room.botTimer) {
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (g.current()?.id === cur.id && s.phase === 'playing' && !s.paused) { g.botTurn(); broadcast(room); }
      else scheduleAutomation(room);
    }, botDelay(1400, 2800));
  }
  // bots react to challenge window
  if (s.phase === 'challenge' && s.pending) {
    const key = `${s.pending.n}:${s.pending.endsAt}`;
    if (room.challengeKey !== key) {
      room.challengeKey = key;
      for (const b of s.players.filter((p) => p.isBot && p.id !== s.pending.playerId)) {
        setTimeout(() => {
          if (s.phase !== 'challenge' || !s.pending || `${s.pending.n}:${s.pending.endsAt}` !== key) return;
          if (g.botWantsChallenge(b.id)) g.challenge(b.id);
          broadcast(room);
        }, botDelay(1500, 4000));
      }
    }
  }
}

// ───────────── HTTP ─────────────
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true }, pingInterval: 10000, pingTimeout: 8000 });

app.get('/api/info', (_req, res) => res.json({ port: PORT, best: getBestLanIp(), addresses: getLanAddresses() }));
// Offline word lookup. Informational only — never used for move validation.
app.get('/api/lookup', (req, res) => {
  const q = typeof req.query.word === 'string' ? req.query.word : '';
  const room = rooms.get(String(req.query.room || '').toUpperCase());
  const r = lookupWord(room ? room.game.dict : dictionaries.get(dictionaries.defaultId), lookup, q);
  if (r.error) return res.status(400).json(r);
  res.set('Cache-Control', 'no-cache').json(r);
});
// Host-only dictionary import. Body: { name, text } where text is a plain word list or Zyzzyva export (WORD<tab>definition).
app.post('/api/dictionaries/import', express.json({ limit: '24mb' }), (req, res) => {
  const room = rooms.get(String(req.get('x-room') || '').toUpperCase());
  const tok = String(req.get('x-host-token') || '');
  const ok = room && tok.length === room.game.s.hostToken.length && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(room.game.s.hostToken));
  if (!ok) return res.status(403).json({ error: 'Only the host can import a dictionary.' });
  if (typeof req.body?.text !== 'string' || typeof req.body?.name !== 'string') return res.status(400).json({ error: 'Send { name, text }.' });
  const r = dictionaries.importText({ name: req.body.name, text: req.body.text });
  if (r.error) return res.status(400).json(r);
  let activated = false;
  if (room.game.s.phase === 'lobby') { room.game.updateSettings({ dictionary: r.id }); syncDict(room.game); activated = true; broadcast(room); }
  res.json({ ...r, activated });
});
app.get('/api/qr', async (req, res) => {
  const data = String(req.query.data || '').slice(0, 300);
  if (!data) return res.status(400).end();
  const svg = await QRCode.toString(data, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000', light: '#fff' } });
  res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
});

if (fs.existsSync(DIST)) {
  app.use(express.static(DIST, { index: false, maxAge: '1h' }));
  app.get(['/', '/host', '/play', '/join', '/spectate'], (_req, res) => res.sendFile(path.join(DIST, 'index.html')));
} else {
  app.get('/', (_req, res) => res.type('text').send('Client not built yet. Run: npm run build   (or use npm run dev → http://localhost:5173)'));
}

// ───────────── sockets ─────────────
io.on('connection', (socket) => {
  const roomOf = () => rooms.get(socket.data.room);
  const reply = (ack, v) => typeof ack === 'function' && ack(v);
  const joinChannel = (code) => { socket.data.room = code; socket.join(`room:${code}`); };

  // ── host ──
  socket.on('host:create', (settings, ack) => {
    const room = makeRoom(new Game({ roomCode: newCode(), dict, settings }));
    syncDict(room.game);
    room.hostSockets.add(socket.id);
    socket.data.host = room.game.s.roomCode;
    joinChannel(room.game.s.roomCode);
    reply(ack, { roomCode: room.game.s.roomCode, hostToken: room.game.s.hostToken });
    broadcast(room);
  });
  socket.on('host:resume', ({ roomCode, hostToken } = {}, ack) => {
    const room = rooms.get(String(roomCode || '').toUpperCase());
    if (!room || room.game.s.hostToken !== hostToken) return reply(ack, { error: 'Room not found' });
    socket.data.host = room.game.s.roomCode;
    room.hostSockets.add(socket.id);
    joinChannel(room.game.s.roomCode);
    reply(ack, { roomCode: room.game.s.roomCode, hostToken });
    broadcast(room);
  });
  socket.on('spectate', ({ roomCode } = {}, ack) => {
    const room = rooms.get(String(roomCode || '').toUpperCase());
    if (!room) return reply(ack, { error: 'Room not found' });
    if (!room.game.s.settings.spectators) return reply(ack, { error: 'Spectators are disabled for this room.' });
    joinChannel(room.game.s.roomCode);
    reply(ack, { ok: true });
    socket.emit('state', stateOf(room.game));
  });

  const hostAction = (name, fn) => socket.on(name, (arg, ack) => {
    const room = roomOf();
    if (!room || socket.data.host !== socket.data.room) return reply(ack, { error: 'Not the host.' });
    try {
      const safeArg = arg && typeof arg === 'object' && !Array.isArray(arg) ? arg : {};
      const r = fn(room.game, safeArg, room) || { ok: true };
      reply(ack, r);
      broadcast(room);
    } catch (e) {
      console.warn(`  ! Socket action ${name} rejected:`, e.message);
      reply(ack, { error: 'The action could not be completed. Please try again.' });
    }
  });
  hostAction('host:settings', (g, a) => {
    if (typeof a.dictionary === 'string' && !dictionaries.has(a.dictionary)) return { error: 'Unknown dictionary.' };
    g.updateSettings(a);
    syncDict(g);
  });
  // House dictionary (data/custom-words.txt): add/remove words and hot-reload every live room's Set + DAWG.
  const reloadHouse = () => { for (const r of rooms.values()) { syncDict(r.game); broadcast(r); } };
  socket.on('host:house', (a, ack) => {
    const room = roomOf();
    if (!room || socket.data.host !== socket.data.room) return reply(ack, { error: 'Not the host.' });
    const arg = a && typeof a === 'object' ? a : {};
    let r;
    if (arg.op === 'list') r = { ok: true };
    else if (arg.op === 'add') {
      const words = (Array.isArray(arg.words) ? arg.words : [arg.word]).slice(0, 50);
      r = { ok: true, added: [] };
      for (const w of words) { const x = dictionaries.addHouse(w, arg.definition); if (x.error) { r = x; break; } r.added.push(x.word); }
      if (r.added?.length) reloadHouse();
    } else if (arg.op === 'remove') { r = dictionaries.removeHouse(arg.word); if (r.ok) reloadHouse(); }
    else r = { error: 'Unknown action.' };
    reply(ack, { ...r, words: dictionaries.listHouse() });
  });
  hostAction('host:addBot', (g, a) => g.addBot(a.level));
  hostAction('host:kick', (g, a) => {
    const r = g.kick(a.playerId);
    const room = roomOf();
    const sid = room.sockets.get(a.playerId);
    if (sid) { io.to(sid).emit('kicked'); room.sockets.delete(a.playerId); }
    return r;
  });
  hostAction('host:takeOver', (g, a) => g.takeOver(a.playerId, a.level));
  hostAction('host:start', (g) => g.start());
  hostAction('host:pause', (g, a) => g.setPaused(!!a.paused));
  hostAction('host:undo', (g, _a, room) => { clearTimeout(room.botTimer); room.botTimer = null; return g.undo(); });
  hostAction('host:skip', (g, _a, room) => { clearTimeout(room.botTimer); room.botTimer = null; return g.hostSkip(); });
  hostAction('host:forceEnd', (g) => g.forceEnd());
  hostAction('host:newGame', (g) => g.resetToLobby());

  // ── players ──
  socket.on('player:join', (arg, ack) => {
    const a = arg && typeof arg === 'object' && !Array.isArray(arg) ? arg : {};
    // Validate every field: sockets accept arbitrary JSON.
    const roomCode = typeof a.roomCode === 'string' ? a.roomCode.slice(0, 8) : '';
    const name = typeof a.name === 'string' ? a.name.slice(0, 40) : '';
    const playerId = typeof a.playerId === 'string' ? a.playerId.slice(0, 64) : '';
    const reconnectToken = typeof a.reconnectToken === 'string' ? a.reconnectToken.slice(0, 128) : '';
    const recoveryCode = typeof a.recoveryCode === 'string' ? a.recoveryCode.replace(/\D/g, '').slice(0, 4) : '';
    const room = rooms.get(String(roomCode || '').trim().toUpperCase());
    if (!room) return reply(ack, { error: 'Room not found. Check the code on the host screen.' });
    const g = room.game;
    let p = playerId && reconnectToken ? g.reconnect(playerId, reconnectToken) : null;
    // Seat recovery requires the unguessable reconnect token. A display name is
    // public room information and must never authorize takeover of a disconnected seat.
    if (!p && recoveryCode) {
      // Recovery codes are only 4 digits: throttle guesses per room (5 misses → 60 s lock).
      const t = Date.now(); const rl = room.recovery || (room.recovery = { fails: 0, until: 0 });
      if (t < rl.until) return reply(ack, { error: 'Too many wrong codes. Try again in a minute.' });
      const r = g.reclaimSeat(name, recoveryCode);
      if (r.error) { if (++rl.fails >= 5) { rl.fails = 0; rl.until = t + 60000; } return reply(ack, r); }
      rl.fails = 0; p = r.player;
    }
    if (!p) {
      if (!name) return reply(ack, { error: 'Session expired — enter your name to join.', needName: true });
      const r = g.addPlayer(name);
      if (r.error) return reply(ack, r);
      p = r.player;
    }
    // One seat = one live socket. A newer connection for the same seat (token holder) takes over; the older
    // device is told so and can no longer act (see playerAction), so there are never two live controllers.
    const old = room.sockets.get(p.id);
    if (old && old !== socket.id) io.to(old).emit('replaced');
    if (socket.data.playerId && socket.data.playerId !== p.id && socket.data.room === g.s.roomCode) room.sockets.delete(socket.data.playerId);
    room.sockets.set(p.id, socket.id);
    socket.data.playerId = p.id;
    joinChannel(g.s.roomCode);
    reply(ack, { roomCode: g.s.roomCode, playerId: p.id, reconnectToken: p.token, name: p.name });
    broadcast(room);
  });

  const playerAction = (name, fn) => socket.on(name, (arg, ack) => {
    const room = roomOf();
    const pid = socket.data.playerId;
    if (!room || !pid || !room.game.player(pid)) return reply(ack, { error: 'Not in a game.' });
    if (room.sockets.get(pid) !== socket.id) return reply(ack, { error: 'This seat is now open on another device.', replaced: true });
    try {
      const safeArg = arg && typeof arg === 'object' && !Array.isArray(arg) ? arg : {};
      const r = fn(room.game, pid, safeArg) || { ok: true };
      reply(ack, r);
      if (!r.error) broadcast(room);
    } catch (e) {
      console.warn(`  ! Socket action ${name} rejected:`, e.message);
      reply(ack, { error: 'The action could not be completed. Please try again.' });
    }
  });
  playerAction('player:draw', (g, pid) => g.drawOpening(pid));
  playerAction('player:play', (g, pid, a) => {
    const r = g.play(pid, a.placements);
    // Strict mode rejected the play: tell the host (only) so they can allow the word. Never broadcast — it would reveal a rack.
    if (r.error && r.invalid?.length) {
      const room = roomOf();
      const payload = { id: Date.now(), player: g.player(pid)?.name, words: [...new Set(r.invalid)].slice(0, 6) };
      for (const sid of room.hostSockets) io.to(sid).emit('host:rejected', payload);
    }
    return r;
  });
  playerAction('player:exchange', (g, pid, a) => g.exchange(pid, a.tileIds));
  playerAction('player:pass', (g, pid) => g.pass(pid));
  playerAction('player:challenge', (g, pid) => g.challenge(pid));
  playerAction('player:accept', (g, pid) => g.acceptPlay(pid));

  // aiming cursor (no letters revealed) — relayed straight to the room, not persisted
  socket.on('player:cursor', (a = {}) => {
    const room = roomOf();
    const pid = socket.data.playerId;
    if (!room || room.game.current()?.id !== pid || room.sockets.get(pid) !== socket.id) return;
    const r = a.r | 0, c = a.c | 0;
    io.to(`room:${room.game.s.roomCode}`).emit('cursor', a.hide ? null : { playerId: pid, r, c, dir: a.dir === 'V' ? 'V' : 'H', count: Math.min(7, a.count | 0) });
  });

  socket.on('disconnect', () => {
    const room = roomOf();
    room?.hostSockets.delete(socket.id);
    const pid = socket.data.playerId;
    if (room && pid && room.sockets.get(pid) === socket.id) {
      room.sockets.delete(pid);
      room.game.setConnected(pid, false);
      broadcast(room);
    }
  });
});

setInterval(() => {
  for (const room of rooms.values()) if (room.game.tick()) broadcast(room);
}, 250);

loadSaves();
for (const r of rooms.values()) scheduleAutomation(r);

server.listen(PORT, HOST, () => {
  const ip = getBestLanIp();
  const line = '─'.repeat(62);
  console.log(`\n  ${line}\n  🎲  SCRABBLE LAN is running\n  ${line}`);
  console.log(`  Host board (this laptop): http://localhost:${PORT}/host`);
  console.log(`  Host board (LAN / TV):    http://${ip}:${PORT}/host`);
  console.log(`  Phones join at:           http://${ip}:${PORT}/join`);
  const others = getLanAddresses().filter((a) => a.address !== ip);
  if (others.length) console.log(`  Other adapters:           ${others.map((a) => `${a.address} (${a.name})`).join(', ')}`);
  console.log(`  Firewall: allow Node.js on Private networks (Windows prompt) / "Allow incoming" (macOS) for port ${PORT}.`);
  console.log(`  ${line}\n`);
});

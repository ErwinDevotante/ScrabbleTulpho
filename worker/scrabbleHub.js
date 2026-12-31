// SQLite-backed Durable Object for Scrabble multiplayer rooms, house words, and custom dictionaries.
// Uses WebSocket Hibernation API and Alarms API so live games survive hibernation and redeploys on Cloudflare's free plan.

import { DurableObject } from 'cloudflare:workers';
import { Game } from '../server/gameEngine.js';
import { bestMove } from '../server/botAI.js';
import { FlatDictionary, SortedDictionary, buildFlatDawg, shardDefs, parseWordList, slug, MIN_WORDS, WORD_RE } from './flatDawg.js';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const CHUNK_SIZE = 256 * 1024; // 256 KB per SQLite chunk row (well under 2 MB DO SQLite row limit)

const HOUR = 3600e3;
const DRAW_AUTO_MS = 20000; // opening draw: draw for anyone who has not tapped the bag by then

/** Saved rooms nobody has touched for this long are removed. */
function roomExpired(state, updatedAt) {
  const ttl = ['playing', 'challenge', 'draw'].includes(state.phase) ? 14 * 24 * HOUR : 24 * HOUR;
  return Date.now() - updatedAt > ttl;
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomSid() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class ScrabbleHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.rooms = new Map(); // code -> { game, timers, recovery }
    this.staticManifest = null; // [{ id, name, count, hasDefs }]
    this.dictCache = new Map(); // `${id}|${house?1:0}` -> FlatDictionary | SortedDictionary
    this.house = new Map(); // WORD -> definition
    this.customDicts = new Map(); // id -> { id, name, count }
    this.readyPromise = null;

    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));

    this.ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS rooms (
          code TEXT PRIMARY KEY,
          state_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS house_words (
          word TEXT PRIMARY KEY,
          definition TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS custom_dicts (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          count INTEGER NOT NULL,
          defs_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS custom_dict_chunks (
          dict_id TEXT NOT NULL,
          chunk_idx INTEGER NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (dict_id, chunk_idx)
        );
        CREATE TABLE IF NOT EXISTS custom_dict_bins (
          dict_id TEXT NOT NULL,
          chunk_idx INTEGER NOT NULL,
          data BLOB NOT NULL,
          PRIMARY KEY (dict_id, chunk_idx)
        );
        CREATE TABLE IF NOT EXISTS custom_dict_defs (
          dict_id TEXT NOT NULL,
          prefix TEXT NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (dict_id, prefix)
        );
      `);
    });
  }

  async ensureReady() {
    if (this.readyPromise) return this.readyPromise;
    // A failed start (e.g. one bad asset fetch) must not poison this object: let the next request try again.
    this.readyPromise = this._init().catch((e) => { this.readyPromise = null; throw e; });
    return this.readyPromise;
  }

  async _init() {
    // 1. Load static dictionary manifest from ASSETS
    try {
      const res = await this.env.ASSETS.fetch(new Request('https://assets.local/data/dictionaries/manifest.json'));
      this.staticManifest = res.ok ? await res.json() : [];
    } catch {
      this.staticManifest = [];
    }

    // 2. Load house words from SQLite (seed from static custom-words.txt on very first boot if empty)
    this.house.clear();
    for (const row of this.sql.exec('SELECT word, definition FROM house_words')) {
      this.house.set(row.word, row.definition || '');
    }
    if (this.house.size === 0) {
      try {
        const res = await this.env.ASSETS.fetch(new Request('https://assets.local/data/custom-words.txt'));
        if (res.ok) {
          const text = await res.text();
          const { words, defs } = parseWordList(text);
          for (const w of words) {
            const def = defs[w] || '';
            this.house.set(w, def);
            this.sql.exec('INSERT OR REPLACE INTO house_words (word, definition) VALUES (?, ?)', w, def);
          }
        }
      } catch { /* ignore */ }
    }

    // 3. Load custom dictionary metadata from SQLite
    this.customDicts.clear();
    for (const row of this.sql.exec('SELECT id, name, count FROM custom_dicts')) {
      this.customDicts.set(row.id, { id: row.id, name: row.name, count: row.count });
    }

    // 4. Load persisted rooms from SQLite
    const defaultDict = await this.getDict(this.defaultDictId(), true);
    this.rooms.clear();
    for (const row of [...this.sql.exec('SELECT code, state_json, updated_at FROM rooms')]) {
      let game;
      try {
        const parsed = JSON.parse(row.state_json);
        // An empty lobby is a host waiting for players, not a dead room: only age removes a room.
        if (!roomExpired(parsed, row.updated_at)) game = Game.fromJSON(parsed, defaultDict, { resume: true });
      } catch { /* unreadable: drop it below */ }
      if (!game) {
        this.sql.exec('DELETE FROM rooms WHERE code = ?', row.code);
        continue;
      }
      await this.syncDict(game);
      this.makeRoom(game, false);
    }

    // 5. Reconcile connection status from hibernated WebSockets
    const online = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAtt(ws);
      if (att.room && att.playerId) online.add(`${att.room}:${att.playerId}`);
    }
    for (const [code, room] of this.rooms) {
      for (const p of room.game.players) {
        const on = online.has(`${code}:${p.id}`);
        if (!p.isBot && p.connected !== on) room.game.setConnected(p.id, on);
      }
      this.planAutomation(room);
    }
    this.scheduleNextAlarm();
  }

  // ───────────────────────────── dictionaries ─────────────────────────────
  allDictMeta() {
    const map = new Map();
    for (const d of this.customDicts.values()) map.set(d.id, { id: d.id, name: d.name, count: d.count, source: 'custom', hasDefs: true });
    // built-in dictionaries win over an import with the same name
    for (const d of this.staticManifest || []) map.set(d.id, { id: d.id, name: d.name, count: d.count, source: 'static', hasDefs: !!d.hasDefs });
    return map;
  }

  defaultDictId() {
    const ids = [...this.allDictMeta().keys()];
    const csw = ids.filter((i) => i.startsWith('csw')).sort().pop();
    return csw || (ids.includes('enable1') ? 'enable1' : ids[0] || null);
  }

  listDicts() {
    const def = this.defaultDictId();
    return [...this.allDictMeta().values()]
      .map(({ id, name, count }) => ({ id, name, count }))
      .sort((a, b) => (a.id === def ? -1 : b.id === def ? 1 : a.name.localeCompare(b.name)));
  }

  resolveDictId(id) {
    const all = this.allDictMeta();
    return all.has(id) ? id : this.defaultDictId();
  }

  async getDict(id, includeHouse = true) {
    const rid = this.resolveDictId(id);
    if (!rid) return new SortedDictionary([], { houseWords: includeHouse ? this.house : null });
    const key = `${rid}|${includeHouse ? 1 : 0}`;
    if (this.dictCache.has(key)) return this.dictCache.get(key);

    const meta = this.allDictMeta().get(rid);
    let dict;
    if (meta?.source === 'custom') {
      dict = new FlatDictionary(this.loadCustomBin(rid), { houseWords: includeHouse ? this.house : null, lexiconId: rid });
    } else {
      const binRes = await this.env.ASSETS.fetch(new Request(`https://assets.local/data/dictionaries/${rid}.dawg.bin`));
      // Never cache a failed load as an empty dictionary: every word would be "invalid" until the object restarts.
      if (!binRes.ok) throw new Error(`Dictionary ${rid} could not be loaded (${binRes.status})`);
      dict = new FlatDictionary(await binRes.arrayBuffer(), { houseWords: includeHouse ? this.house : null, lexiconId: rid });
    }

    if (this.dictCache.size >= 4) this.dictCache.delete(this.dictCache.keys().next().value);
    this.dictCache.set(key, dict);
    return dict;
  }

  storeCustomBin(id, u32) {
    const bytes = new Uint8Array(u32.buffer, u32.byteOffset, u32.byteLength);
    this.sql.exec('DELETE FROM custom_dict_bins WHERE dict_id = ?', id);
    for (let i = 0, idx = 0; i < bytes.length; i += CHUNK_SIZE, idx++) {
      this.sql.exec('INSERT INTO custom_dict_bins (dict_id, chunk_idx, data) VALUES (?, ?, ?)', id, idx, bytes.slice(i, i + CHUNK_SIZE).buffer);
    }
  }

  /** Flat DAWG of an imported dictionary. Imports saved as text by v1.2 are converted on first use. */
  loadCustomBin(id) {
    const chunks = [...this.sql.exec('SELECT data FROM custom_dict_bins WHERE dict_id = ? ORDER BY chunk_idx', id)].map((r) => new Uint8Array(r.data));
    if (chunks.length) {
      const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const c of chunks) { out.set(c, at); at += c.length; }
      return out.buffer;
    }
    let text = '';
    for (const r of this.sql.exec('SELECT data FROM custom_dict_chunks WHERE dict_id = ? ORDER BY chunk_idx', id)) text += r.data;
    const u32 = buildFlatDawg(text.split('\n').filter(Boolean));
    this.storeCustomBin(id, u32);
    this.sql.exec('DELETE FROM custom_dict_chunks WHERE dict_id = ?', id);
    return u32;
  }

  /** Definition from the house list or the active lexicon; loads only the word's two-letter shard. */
  async define(dict, word) {
    if (word.length < 2) return null;
    if (dict.house?.get(word)) return dict.house.get(word);
    const meta = this.allDictMeta().get(dict.lexiconId);
    if (!meta?.hasDefs) return null;
    const prefix = word.slice(0, 2);
    try {
      if (meta.source === 'static') {
        const res = await this.env.ASSETS.fetch(new Request(`https://assets.local/data/dictionaries/defs/${meta.id}/${prefix.toLowerCase()}.json`));
        return res.ok ? (await res.json())[word] || null : null;
      }
      const row = [...this.sql.exec('SELECT data FROM custom_dict_defs WHERE dict_id = ? AND prefix = ?', meta.id, prefix)][0];
      if (row) return JSON.parse(row.data)[word] || null;
      const old = [...this.sql.exec('SELECT defs_json FROM custom_dicts WHERE id = ?', meta.id)][0];
      return JSON.parse(old?.defs_json || '{}')[word] || null;
    } catch {
      return null;
    }
  }

  async syncDict(game) {
    game.dict = await this.getDict(game.s.settings?.dictionary, game.s.settings?.houseWords !== false);
  }

  listHouse() {
    return [...this.house]
      .map(([word, definition]) => ({ word, definition }))
      .sort((a, b) => a.word.localeCompare(b.word));
  }

  addHouseWord(rawWord, definition = '') {
    const w = String(rawWord || '').trim().toUpperCase();
    if (!WORD_RE.test(w)) return { error: 'House words must be 2–15 letters (A–Z).' };
    const cleanDef = String(definition || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 400);
    this.house.set(w, cleanDef);
    this.sql.exec('INSERT OR REPLACE INTO house_words (word, definition) VALUES (?, ?)', w, cleanDef);
    return { ok: true, word: w };
  }

  removeHouseWord(rawWord) {
    const w = String(rawWord || '').trim().toUpperCase();
    if (!this.house.delete(w)) return { error: 'That word is not in the house dictionary.' };
    this.sql.exec('DELETE FROM house_words WHERE word = ?', w);
    return { ok: true, word: w };
  }

  // ───────────────────────────── rooms & sockets ─────────────────────────────
  newCode() {
    let c;
    do {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      c = Array.from(bytes, (b) => LETTERS[b % LETTERS.length]).join('');
    } while (this.rooms.has(c));
    return c;
  }

  getAtt(ws) {
    return ws.deserializeAttachment() || { sid: randomSid(), room: null, hostRoom: null, playerId: null };
  }

  setAtt(ws, patch) {
    const next = { ...this.getAtt(ws), ...patch };
    ws.serializeAttachment(next);
    return next;
  }

  send(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch { /* socket closing */ }
  }

  roomSockets(code) {
    const all = [];
    const hosts = [];
    const players = new Map(); // playerId -> ws
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAtt(ws);
      if (att.room === code) {
        all.push(ws);
        if (att.hostRoom === code) hosts.push(ws);
        if (att.playerId) players.set(att.playerId, ws);
      }
    }
    return { all, hosts, players };
  }

  makeRoom(game, persist = true) {
    const code = game.s.roomCode;
    const room = {
      game,
      timers: { drawBotAt: null, drawResolveAt: null, botTurnAt: null, challengeKey: null, challengeAt: null },
      recovery: { fails: 0, until: 0 },
    };
    game.fx = (type, data) => {
      const { all } = this.roomSockets(code);
      const msg = JSON.stringify({ e: 'fx', d: { type, ...data } });
      for (const ws of all) {
        try { ws.send(msg); } catch { /* ignore */ }
      }
    };
    game.changed = () => {
      this.broadcast(room);
    };
    game.onAnalyze = (entry, boardBefore, rackBefore) => {
      // Run fast bounded best-move analysis asynchronously via waitUntil so it never blocks the move ack
      this.ctx.waitUntil(
        Promise.resolve().then(() => {
          try {
            if (!game.dict?.size || !game.dict?.isFlat) return;
            const best = bestMove(boardBefore, rackBefore, game.dict, { maxSteps: 1500000 });
            if (best) {
              const main = best.words.find((w) => w.isMain);
              const h = game.s.history.find((x) => x.i === entry.i && x.ts === entry.ts);
              if (h) h.best = { score: best.score, word: main?.word, coord: best.coord, bingo: best.bingo };
              if (game.s.end) game.s.end.awards = game.computeAwards();
              this.saveRoom(room);
              this.broadcast(room);
            }
          } catch { /* non-fatal */ }
        }),
      );
    };
    this.rooms.set(code, room);
    if (persist) this.saveRoom(room);
    return room;
  }

  saveRoom(room) {
    const g = room.game;
    const code = g.s.roomCode;
    const json = JSON.stringify(g.toJSON());
    this.sql.exec('INSERT OR REPLACE INTO rooms (code, state_json, updated_at) VALUES (?, ?, ?)', code, json, Date.now());
  }

  stateOf(g) {
    const rid = this.resolveDictId(g.s.settings.dictionary);
    const meta = this.allDictMeta().get(rid);
    return {
      ...g.publicState(),
      dictionaries: this.listDicts(),
      houseCount: this.house.size,
      dictionaryName: meta?.name || null,
    };
  }

  broadcast(room) {
    const g = room.game;
    const code = g.s.roomCode;
    const { all, hosts, players } = this.roomSockets(code);
    const stateMsg = JSON.stringify({ e: 'state', d: this.stateOf(g) });
    for (const ws of all) {
      try { ws.send(stateMsg); } catch { /* ignore */ }
    }
    for (const [pid, ws] of players) {
      const priv = g.privateState(pid);
      if (priv) this.send(ws, { e: 'private', d: priv });
    }
    if (hosts.length) {
      const seats = g.s.players
        .filter((p) => !p.isBot || p.takenOver)
        .map((p) => ({ id: p.id, name: p.name, code: p.recoveryCode, connected: p.connected && !p.takenOver, takenOver: !!p.takenOver }));
      const seatsMsg = JSON.stringify({ e: 'host:seats', d: seats });
      for (const ws of hosts) {
        try { ws.send(seatsMsg); } catch { /* ignore */ }
      }
    }
    this.saveRoom(room);
    this.planAutomation(room);
    this.scheduleNextAlarm();
  }

  // ───────────────────────────── alarms & bot automation ─────────────────────────────
  planAutomation(room) {
    const g = room.game;
    const s = g.s;
    const t = Date.now();
    const tm = room.timers;

    // Opening draw: bots draw, then resolve
    if (s.phase === 'draw' && s.draw) {
      const botPending = s.draw.eligible.some((id) => {
        const p = g.player(id);
        return p?.isBot && !s.draw.results[id];
      });
      if (botPending && !tm.drawBotAt) tm.drawBotAt = t + 750;
      if (!botPending) tm.drawBotAt = null;
      tm.drawAutoAt = s.draw.complete ? null : (s.draw.startedAt || t) + DRAW_AUTO_MS;
      if (s.draw.complete && !tm.drawResolveAt) tm.drawResolveAt = t + 2400;
      if (!s.draw.complete) tm.drawResolveAt = null;
    } else {
      tm.drawBotAt = null;
      tm.drawAutoAt = null;
      tm.drawResolveAt = null;
    }

    // Bot turn
    const cur = g.current();
    if (s.phase === 'playing' && !s.paused && cur?.isBot) {
      // leave the shared screen time to show the previous word before the bot answers
      if (!tm.botTurnAt) tm.botTurnAt = t + 1500 + Math.min(7, s.lastMove?.i === s.history.length ? s.lastMove.cells.length : 0) * 260;
    } else {
      tm.botTurnAt = null;
    }

    // Bot challenge window reaction
    if (s.phase === 'challenge' && s.pending && !s.paused) {
      const key = `${s.pending.n}:${s.pending.endsAt}`;
      if (tm.challengeKey !== key) {
        const hasOtherBot = s.players.some((p) => p.isBot && p.id !== s.pending.playerId);
        tm.challengeKey = key;
        tm.challengeAt = hasOtherBot ? t + 1800 : null;
      }
    } else {
      tm.challengeKey = null;
      tm.challengeAt = null;
    }
  }

  scheduleNextAlarm() {
    let earliest = Infinity;
    const consider = (ts) => {
      if (Number.isFinite(ts) && ts < earliest) earliest = ts;
    };

    for (const room of this.rooms.values()) {
      const g = room.game;
      const s = g.s;
      const tm = room.timers;
      if (tm.drawBotAt) consider(tm.drawBotAt);
      if (tm.drawAutoAt) consider(tm.drawAutoAt);
      if (tm.drawResolveAt) consider(tm.drawResolveAt);
      if (tm.botTurnAt) consider(tm.botTurnAt);
      if (tm.challengeAt) consider(tm.challengeAt);

      if (!s.paused) {
        if (s.phase === 'challenge' && s.pending?.endsAt) consider(s.pending.endsAt);
        if (s.phase === 'playing') {
          const hold = g.holdInfo();
          if (hold) consider(Date.now() + hold.graceLeftMs + 50);
          else if (s.turnDeadline) consider(s.turnDeadline);
        }
      }
    }

    if (Number.isFinite(earliest)) {
      const target = Math.max(Date.now() + 80, earliest);
      this.ctx.storage.setAlarm(target);
    }
  }

  async alarm() {
    await this.ensureReady();
    const now = Date.now();

    for (const room of this.rooms.values()) {
      const g = room.game;
      const s = g.s;
      const tm = room.timers;
      let dirty = false;

      // 1. Opening draw bots
      if (tm.drawBotAt && now >= tm.drawBotAt) {
        tm.drawBotAt = null;
        if (s.phase === 'draw' && s.draw) {
          for (const id of s.draw.eligible) {
            const p = g.player(id);
            if (p?.isBot && !s.draw.results[id]) {
              g.drawOpening(id);
              dirty = true;
              break; // stagger one bot per alarm tick
            }
          }
        }
      }

      // 1b. Somebody is away: draw for them so the game can start
      if (tm.drawAutoAt && now >= tm.drawAutoAt) {
        tm.drawAutoAt = null;
        if (s.phase === 'draw' && s.draw && !s.draw.complete) {
          for (const id of s.draw.eligible) if (!s.draw.results[id]) g.drawOpening(id);
          dirty = true;
        }
      }

      // 2. Resolve opening draw
      if (tm.drawResolveAt && now >= tm.drawResolveAt) {
        tm.drawResolveAt = null;
        if (s.phase === 'draw' && s.draw?.complete) {
          g.resolveDraw();
          dirty = true;
        }
      }

      // 3. Bot turn
      if (tm.botTurnAt && now >= tm.botTurnAt) {
        tm.botTurnAt = null;
        if (s.phase === 'playing' && !s.paused && g.current()?.isBot) {
          g.botTurn();
          dirty = true;
        }
      }

      // 4. Bot challenge reaction
      if (tm.challengeAt && now >= tm.challengeAt) {
        tm.challengeAt = null;
        if (s.phase === 'challenge' && s.pending && !s.paused) {
          for (const b of s.players.filter((p) => p.isBot && p.id !== s.pending.playerId && !s.pending.accepted.includes(p.id))) {
            if (s.phase !== 'challenge') break;
            // a bot that lets the play stand counts as "accepted", so the window can close early
            if (g.botWantsChallenge(b.id)) g.challenge(b.id);
            else g.acceptPlay(b.id);
            dirty = true;
          }
        }
      }

      // 5. Clock / challenge window tick
      if (g.tick()) dirty = true;

      if (dirty) this.broadcast(room);
      else this.planAutomation(room);
    }

    this.scheduleNextAlarm();
  }

  // ───────────────────────────── HTTP & WebSocket entry ─────────────────────────────
  async fetch(request) {
    await this.ensureReady();
    const url = new URL(request.url);

    // WebSocket upgrade
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      this.setAtt(server, { sid: randomSid(), room: null, hostRoom: null, playerId: null });
      return new Response(null, { status: 101, webSocket: client });
    }

    // Internal word validity check for /api/lookup
    if (url.pathname === '/internal/check-word') {
      const word = String(url.searchParams.get('word') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 30);
      const roomCode = String(url.searchParams.get('room') || '').toUpperCase();
      const room = this.rooms.get(roomCode);
      const dict = room ? room.game.dict : await this.getDict(this.defaultDictId(), true);
      const valid = word.length > 0 && word.length <= 15 && dict.has(word);
      const lexDef = await this.define(dict, word);
      const suggestions = valid ? [] : dict.suggest(word.slice(0, 3), 8);
      return Response.json({ valid, lexDef, suggestions });
    }

    // Internal host-only dictionary import
    if (url.pathname === '/internal/import-dictionary' && request.method === 'POST') {
      const roomCode = String(request.headers.get('x-room') || '').toUpperCase();
      const tok = String(request.headers.get('x-host-token') || '');
      const room = this.rooms.get(roomCode);
      if (!room || !timingSafeEqualStr(tok, room.game.s.hostToken)) {
        return Response.json({ error: 'Only the host can import a dictionary.' }, { status: 403 });
      }
      const label = decodeURIComponent(request.headers.get('x-dict-name') || '').trim().slice(0, 40);
      const id = slug(label);
      if (!id) return Response.json({ error: 'Give the dictionary a name (letters and numbers).' }, { status: 400 });
      if (id === 'legacy' || (this.staticManifest || []).some((d) => d.id === id)) {
        return Response.json({ error: 'That name belongs to a built-in dictionary. Pick another one.' }, { status: 400 });
      }

      const { words, defs } = parseWordList(await request.text());
      if (words.length < MIN_WORDS) {
        return Response.json({
          error: `Only ${words.length} valid words found (need at least ${MIN_WORDS}). Use one word per line, or WORD<tab>definition.`,
        }, { status: 400 });
      }

      this.ctx.storage.transactionSync(() => {
        this.sql.exec('INSERT OR REPLACE INTO custom_dicts (id, name, count, defs_json) VALUES (?, ?, ?, ?)', id, label, words.length, '{}');
        this.sql.exec('DELETE FROM custom_dict_chunks WHERE dict_id = ?', id);
        this.storeCustomBin(id, buildFlatDawg(words));
        this.sql.exec('DELETE FROM custom_dict_defs WHERE dict_id = ?', id);
        for (const [prefix, d] of shardDefs(defs)) {
          this.sql.exec('INSERT INTO custom_dict_defs (dict_id, prefix, data) VALUES (?, ?, ?)', id, prefix, JSON.stringify(d));
        }
      });
      this.customDicts.set(id, { id, name: label, count: words.length });
      for (const k of [...this.dictCache.keys()]) if (k.startsWith(`${id}|`)) this.dictCache.delete(k);

      let activated = false;
      if (room.game.s.phase === 'lobby') {
        room.game.updateSettings({ dictionary: id });
        await this.syncDict(room.game);
        activated = true;
        this.broadcast(room);
      }
      return Response.json({ ok: true, id, name: label, count: words.length, definitions: Object.keys(defs).length, activated });
    }

    return new Response('Not found', { status: 404 });
  }

  // ───────────────────────────── WebSocket message handling ─────────────────────────────
  async webSocketMessage(ws, rawMessage) {
    await this.ensureReady();
    if (rawMessage === 'ping') {
      try { ws.send('pong'); } catch { /* ignore */ }
      return;
    }
    let msg;
    try {
      msg = JSON.parse(typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage));
    } catch {
      return;
    }
    if (!msg || typeof msg.e !== 'string') return;
    const ev = msg.e;
    const arg = msg.d;
    const ackId = msg.id;
    const reply = (v) => {
      if (ackId !== undefined) this.send(ws, { ack: ackId, d: v });
    };

    const att = this.getAtt(ws);
    const roomOf = () => (att.room ? this.rooms.get(att.room) : null);

    try {
      // ── host lifecycle ──
      if (ev === 'host:create') {
        const defaultDict = await this.getDict(this.defaultDictId(), true);
        const game = new Game({ roomCode: this.newCode(), dict: defaultDict, settings: arg });
        await this.syncDict(game);
        const room = this.makeRoom(game);
        this.setAtt(ws, { room: game.s.roomCode, hostRoom: game.s.roomCode, playerId: null });
        reply({ roomCode: game.s.roomCode, hostToken: game.s.hostToken });
        this.broadcast(room);
        return;
      }

      if (ev === 'host:resume') {
        const a = arg && typeof arg === 'object' ? arg : {};
        const room = this.rooms.get(String(a.roomCode || '').toUpperCase());
        if (!room || !timingSafeEqualStr(String(a.hostToken || ''), room.game.s.hostToken)) {
          return reply({ error: 'Room not found' });
        }
        this.setAtt(ws, { room: room.game.s.roomCode, hostRoom: room.game.s.roomCode, playerId: null });
        reply({ roomCode: room.game.s.roomCode, hostToken: a.hostToken });
        this.broadcast(room);
        return;
      }

      if (ev === 'spectate') {
        const a = arg && typeof arg === 'object' ? arg : {};
        const room = this.rooms.get(String(a.roomCode || '').toUpperCase());
        if (!room) return reply({ error: 'Room not found' });
        if (!room.game.s.settings.spectators) return reply({ error: 'Spectators are disabled for this room.' });
        this.setAtt(ws, { room: room.game.s.roomCode, hostRoom: null, playerId: null });
        reply({ ok: true });
        this.send(ws, { e: 'state', d: this.stateOf(room.game) });
        return;
      }

      // ── host actions ──
      if (ev.startsWith('host:')) {
        const room = roomOf();
        if (!room || att.hostRoom !== att.room) return reply({ error: 'Not the host.' });
        const safeArg = arg && typeof arg === 'object' && !Array.isArray(arg) ? arg : {};
        const g = room.game;

        if (ev === 'host:settings') {
          if (typeof safeArg.dictionary === 'string' && !this.allDictMeta().has(safeArg.dictionary)) {
            return reply({ error: 'Unknown dictionary.' });
          }
          g.updateSettings(safeArg);
          await this.syncDict(g);
          reply({ ok: true });
          if (safeArg.spectators === false) {
            for (const mirror of this.roomSockets(g.s.roomCode).all) {
              const a = this.getAtt(mirror);
              if (a.hostRoom || a.playerId) continue;
              this.send(mirror, { e: 'spectateEnd', d: {} });
              this.setAtt(mirror, { room: null });
            }
          }
          this.broadcast(room);
          return;
        }

        if (ev === 'host:house') {
          let r;
          if (safeArg.op === 'list') r = { ok: true };
          else if (safeArg.op === 'add') {
            const words = (Array.isArray(safeArg.words) ? safeArg.words : [safeArg.word]).slice(0, 50);
            r = { ok: true, added: [] };
            for (const w of words) {
              const x = this.addHouseWord(w, safeArg.definition);
              if (x.error) { r = x; break; }
              r.added.push(x.word);
            }
            if (r.added?.length) {
              for (const rm of this.rooms.values()) this.broadcast(rm);
            }
          } else if (safeArg.op === 'remove') {
            r = this.removeHouseWord(safeArg.word);
            if (r.ok) {
              for (const rm of this.rooms.values()) this.broadcast(rm);
            }
          } else {
            r = { error: 'Unknown action.' };
          }
          reply({ ...r, words: this.listHouse() });
          return;
        }

        let r = { ok: true };
        if (ev === 'host:addBot') r = g.addBot(safeArg.level);
        else if (ev === 'host:kick') {
          r = g.kick(safeArg.playerId);
          const { players } = this.roomSockets(g.s.roomCode);
          const targetWs = players.get(safeArg.playerId);
          if (targetWs) {
            this.send(targetWs, { e: 'kicked', d: {} });
            this.setAtt(targetWs, { playerId: null });
          }
        } else if (ev === 'host:takeOver') {
          r = g.takeOver(safeArg.playerId, safeArg.level);
          const seatWs = r.ok && this.roomSockets(g.s.roomCode).players.get(safeArg.playerId);
          if (seatWs) {
            this.send(seatWs, { e: 'takenOver', d: {} });
            this.setAtt(seatWs, { playerId: null });
          }
        }
        else if (ev === 'host:start') r = g.start();
        else if (ev === 'host:pause') g.setPaused(!!safeArg.paused);
        else if (ev === 'host:undo') { room.timers.botTurnAt = null; r = g.undo(); }
        else if (ev === 'host:skip') { room.timers.botTurnAt = null; r = g.hostSkip(); }
        else if (ev === 'host:forceEnd') r = g.forceEnd();
        else if (ev === 'host:rematch') r = g.rematch();
        else if (ev === 'host:newGame') g.resetToLobby();
        else return reply({ error: 'Unknown host action.' });

        reply(r || { ok: true });
        this.broadcast(room);
        return;
      }

      // ── player join ──
      if (ev === 'player:join') {
        const a = arg && typeof arg === 'object' && !Array.isArray(arg) ? arg : {};
        const roomCode = typeof a.roomCode === 'string' ? a.roomCode.slice(0, 8) : '';
        const name = typeof a.name === 'string' ? a.name.slice(0, 40) : '';
        const playerId = typeof a.playerId === 'string' ? a.playerId.slice(0, 64) : '';
        const reconnectToken = typeof a.reconnectToken === 'string' ? a.reconnectToken.slice(0, 128) : '';
        const recoveryCode = typeof a.recoveryCode === 'string' ? a.recoveryCode.replace(/\D/g, '').slice(0, 4) : '';

        const room = this.rooms.get(String(roomCode || '').trim().toUpperCase());
        if (!room) return reply({ error: 'Room not found. Check the code on the host screen.' });
        const g = room.game;

        let p = playerId && reconnectToken ? g.reconnect(playerId, reconnectToken) : null;
        if (!p && recoveryCode) {
          const t = Date.now();
          const rl = room.recovery;
          if (t < rl.until) return reply({ error: 'Too many wrong codes. Try again in a minute.' });
          const r = g.reclaimSeat(name, recoveryCode);
          if (r.error) {
            if (++rl.fails >= 5) { rl.fails = 0; rl.until = t + 60000; }
            return reply(r);
          }
          rl.fails = 0;
          p = r.player;
        }
        if (!p) {
          if (!name) return reply({ error: 'Session expired — enter your name to join.', needName: true });
          const r = g.addPlayer(name);
          if (r.error) return reply(r);
          p = r.player;
        }

        // One seat = one live WebSocket
        const { players } = this.roomSockets(g.s.roomCode);
        const oldWs = players.get(p.id);
        if (oldWs && oldWs !== ws) {
          this.send(oldWs, { e: 'replaced', d: {} });
          this.setAtt(oldWs, { playerId: null });
        }

        this.setAtt(ws, { room: g.s.roomCode, hostRoom: null, playerId: p.id });
        reply({ roomCode: g.s.roomCode, playerId: p.id, reconnectToken: p.token, name: p.name });
        this.broadcast(room);
        return;
      }

      // ── player cursor (ephemeral, not persisted) ──
      if (ev === 'player:cursor') {
        const room = roomOf();
        const pid = att.playerId;
        if (!room || !pid || room.game.current()?.id !== pid) return;
        const a = arg && typeof arg === 'object' ? arg : {};
        const r = a.r | 0;
        const c = a.c | 0;
        const payload = a.hide ? null : { playerId: pid, r, c, dir: a.dir === 'V' ? 'V' : 'H',
          // squares only: the shared screen shows these tiles face down
          cells: (Array.isArray(a.cells) ? a.cells : []).slice(0, 7).map((x) => ({ r: x?.r | 0, c: x?.c | 0 })).filter((x) => x.r >= 0 && x.c >= 0 && x.r < 15 && x.c < 15) };
        const { all } = this.roomSockets(room.game.s.roomCode);
        const msgStr = JSON.stringify({ e: 'cursor', d: payload });
        for (const s of all) {
          try { s.send(msgStr); } catch { /* ignore */ }
        }
        return;
      }

      // ── player turn actions ──
      if (ev.startsWith('player:')) {
        const room = roomOf();
        const pid = att.playerId;
        if (!room || !pid || !room.game.player(pid)) return reply({ error: 'Not in a game.' });
        const { players } = this.roomSockets(room.game.s.roomCode);
        if (players.get(pid) !== ws) {
          return reply({ error: 'This seat is now open on another device.', replaced: true });
        }
        const safeArg = arg && typeof arg === 'object' && !Array.isArray(arg) ? arg : {};
        const g = room.game;
        let r;
        if (ev === 'player:draw') r = g.drawOpening(pid);
        else if (ev === 'player:check') return reply(g.checkPlay(pid, safeArg.placements));
        else if (ev === 'player:leave') {
          // in the lobby the seat is freed; mid-game it stays (offline) so the host can hand it to a bot
          if (g.s.phase === 'lobby') g.kick(pid);
          else g.setConnected(pid, false);
          this.setAtt(ws, { room: null, playerId: null });
          r = { ok: true };
        }
        else if (ev === 'player:play') {
          r = g.play(pid, safeArg.placements);
          if (r.error && r.invalid?.length) {
            const payload = { id: Date.now(), player: g.player(pid)?.name, words: [...new Set(r.invalid)].slice(0, 6) };
            const { hosts } = this.roomSockets(g.s.roomCode);
            const msgStr = JSON.stringify({ e: 'host:rejected', d: payload });
            for (const hws of hosts) {
              try { hws.send(msgStr); } catch { /* ignore */ }
            }
          }
        } else if (ev === 'player:exchange') r = g.exchange(pid, safeArg.tileIds);
        else if (ev === 'player:pass') r = g.pass(pid);
        else if (ev === 'player:challenge') r = g.challenge(pid);
        else if (ev === 'player:accept') r = g.acceptPlay(pid);
        else return reply({ error: 'Unknown player action.' });

        reply(r || { ok: true });
        if (!r?.error) this.broadcast(room);
      }
    } catch (e) {
      reply({ error: 'The action could not be completed. Please try again.' });
    }
  }

  async webSocketClose(ws) {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    await this.handleDisconnect(ws);
  }

  async handleDisconnect(ws) {
    await this.ensureReady();
    const att = this.getAtt(ws);
    if (!att.room || !att.playerId) return;
    const room = this.rooms.get(att.room);
    if (!room) return;
    // Only mark offline if no other active socket holds this seat
    const otherActive = this.ctx.getWebSockets().some((s) => {
      if (s === ws) return false;
      const a = this.getAtt(s);
      return a.room === att.room && a.playerId === att.playerId;
    });
    if (!otherActive) {
      room.game.setConnected(att.playerId, false);
      this.broadcast(room);
    }
  }
}

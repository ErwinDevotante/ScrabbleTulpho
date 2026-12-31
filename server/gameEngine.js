import crypto from 'node:crypto';
// Server-authoritative Scrabble game engine. One Game per room.
// Never exposes the bag or other players' racks via publicState().

import { emptyBoard, RACK_SIZE, BINGO_BONUS, coordLabel } from '../shared/boardConfig.js';
import { createBag, shuffle, rackValue, randomInt, DISTRIBUTION } from '../shared/tileDistribution.js';
import { evaluateMove } from '../shared/scoring.js';
import { bestMove, chooseBotMove, chooseExchange } from './botAI.js';

export const MAX_PLAYERS = 4;
export const MAX_PLAYERS_LARGE = 6; // with the "six players" house rule
export const DEFAULT_SETTINGS = {
  mode: 'strict',              // 'strict' | 'challenge'
  challengePenalty: 'double',  // 'double' (challenger loses next turn) | 'plus5'
  challengeSeconds: 12,
  timer: 'off',                // 'off' | 'turn' | 'chess'
  turnSeconds: 90,
  chessMinutes: 25,
  overtimePenalty: 10,         // points per started overtime minute (chess clock)
  openingDraw: true,
  revealUnseen: true,
  livePreview: true,
  spectators: true,
  dictionary: null,            // lexicon id (data/dictionaries/<id>.txt); null = server default
  sixPlayers: false,           // house rule: seat up to 6 instead of 4
  houseWords: true,            // merge data/custom-words.txt on top of the lexicon
  tileInfo: 'full',            // 'hidden' | 'count' | 'full' — what players may see of the bag
};

const BOT_NAMES = ['Ada', 'Turing', 'Hopper', 'Lovelace', 'Knuth', 'Babbage', 'Shannon', 'Dijkstra'];
const token = (n = 12) => crypto.randomBytes(n).toString('hex');
const clone = (x) => JSON.parse(JSON.stringify(x));
const now = () => Date.now();

function sanitizeSettings(s, base = DEFAULT_SETTINGS) {
  const out = { ...base };
  if (!s || typeof s !== 'object') return out;
  if (['strict', 'challenge'].includes(s.mode)) out.mode = s.mode;
  if (['double', 'plus5'].includes(s.challengePenalty)) out.challengePenalty = s.challengePenalty;
  if (['off', 'turn', 'chess'].includes(s.timer)) out.timer = s.timer;
  const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d);
  out.turnSeconds = num(s.turnSeconds, 15, 600, out.turnSeconds);
  out.chessMinutes = num(s.chessMinutes, 1, 90, out.chessMinutes);
  out.challengeSeconds = num(s.challengeSeconds, 5, 60, out.challengeSeconds);
  out.overtimePenalty = num(s.overtimePenalty, 0, 100, out.overtimePenalty);
  if (typeof s.dictionary === 'string' && /^[a-z0-9-]{1,40}$/.test(s.dictionary)) out.dictionary = s.dictionary;
  if (['hidden', 'count', 'full'].includes(s.tileInfo)) out.tileInfo = s.tileInfo;
  for (const k of ['openingDraw', 'revealUnseen', 'livePreview', 'spectators', 'houseWords', 'sixPlayers'])
    if (typeof s[k] === 'boolean') out[k] = s[k];
  return out;
}

// Time a disconnected current player may be offline without their turn timer / chess clock running.
export const RECONNECT_GRACE_MS = 60000;

/** Compact history row used in the end-of-game match history. */
function lightEntry(h) {
  const main = h.words?.find((w) => w.isMain);
  return {
    i: h.i, type: h.type, playerId: h.playerId, name: h.name, score: (h.score || 0) + (h.bonus || 0), bingo: !!h.bingo,
    word: main?.word || null, coord: h.coord || null, cells: main?.cells || null, extra: h.words ? h.words.length - 1 : 0,
  };
}

function newStats() {
  return { turns: 0, totalTimeMs: 0, bingos: 0, challengesWon: 0, challengesLost: 0, bluffs: 0, bluffsCaught: 0 };
}

export class Game {
  constructor({ roomCode, dict, settings }) {
    this.dict = dict;
    this.fx = () => {};        // (type, data) => void   — wired by server
    this.changed = () => {};   // () => void             — wired by server
    this.s = {
      roomCode,
      hostToken: token(),
      createdAt: now(),
      phase: 'lobby',
      settings: sanitizeSettings(settings),
      players: [],
      bag: [],
      board: emptyBoard(),
      turnIndex: 0,
      moveCounter: 0,
      history: [],
      scorelessStreak: 0,
      lastMove: null,
      paused: false,
      turnStartedAt: 0,
      turnDeadline: null,
      pending: null,
      draw: null,
      end: null,
      snapshots: [],
    };
  }

  /**
   * Restore a saved game. `resume: true` keeps every clock, deadline and connection flag exactly as saved: Durable Objects
   * hibernate after ~10 s of silence, so a reload is routine and must be invisible to the players. Without it (a server that
   * was really down) the clocks restart and seats begin offline.
   */
  static fromJSON(obj, dict, { resume = false } = {}) {
    const g = new Game({ roomCode: obj.roomCode, dict });
    g.s = { ...g.s, ...obj, settings: sanitizeSettings(obj.settings) };
    if (resume) return g;
    for (const p of g.s.players) { p.connected = false; delete p._drawing; }
    const t = now();
    g.s.turnStartedAt = t;
    g.s.offlineSince = null; g.s.graceUsedMs = 0;
    const cp = g.current();
    if (g.s.phase === 'playing' && cp && !cp.isBot) g.s.offlineSince = t; // restored seats start offline: give them the grace window
    if (g.s.settings.timer === 'turn' && g.s.phase === 'playing') g.s.turnDeadline = t + g.s.settings.turnSeconds * 1000;
    if (g.s.pending) g.s.pending.endsAt = t + g.s.settings.challengeSeconds * 1000;
    return g;
  }
  toJSON() {
    return { ...this.s, snapshots: this.s.snapshots.slice(-10) };
  }

  // ───────────────────────────── players ─────────────────────────────
  get players() { return this.s.players; }
  player(id) { return this.s.players.find((p) => p.id === id) || null; }
  current() { return this.s.players[this.s.turnIndex] || null; }
  get maxPlayers() { return this.s.settings.sixPlayers ? MAX_PLAYERS_LARGE : MAX_PLAYERS; }
  /** Scoreless turns in a row that end the game: 6, or two full rounds at a big table (6 would be one round of passes). */
  get scorelessLimit() { return this.s.players.length > MAX_PLAYERS ? this.s.players.length * 2 : 6; }

  uniqueName(name) {
    let base = String(name || '').replace(/[^\p{L}\p{N} _.'-]/gu, '').trim().slice(0, 16) || 'Player';
    let n = base, i = 2;
    while (this.s.players.some((p) => p.name.toLowerCase() === n.toLowerCase())) n = `${base} ${i++}`;
    return n;
  }

  addPlayer(name) {
    if (this.s.phase !== 'lobby') return { error: 'Game already started — ask the host to start a new game.' };
    if (this.s.players.length >= this.maxPlayers) return { error: `Room is full (${this.maxPlayers} players max).` };
    const p = {
      id: 'p_' + token(4), token: token(), name: this.uniqueName(name), isBot: false, botLevel: null,
      score: 0, rack: [], connected: true, clockMs: 0, skipNext: false, stats: newStats(), joinedAt: now(),
      recoveryCode: String(randomInt(10000)).padStart(4, '0'),
    };
    this.s.players.push(p);
    return { player: p };
  }

  /** Reclaim a disconnected human seat with its 4-digit recovery code (shown only to the host). Rotates the reconnect token. */
  reclaimSeat(name, code) {
    const want = String(name || '').trim().toLowerCase();
    const p = this.s.players.find((x) => (!x.isBot || x.takenOver) && x.name.toLowerCase() === want);
    if (!p || !p.recoveryCode || String(code) !== p.recoveryCode) return { error: 'Name and recovery code do not match.' };
    if (p.connected && !p.takenOver) return { error: 'That seat is still connected on another device. Ask the host to check it, or use that device.' };
    p.token = token();
    this.handBack(p);
    p.connected = true;
    if (this.current()?.id === p.id) this.settleHold();
    return { player: p };
  }

  addBot(level = 'medium') {
    if (this.s.phase !== 'lobby') return { error: 'Bots can only be added in the lobby.' };
    if (this.s.players.length >= this.maxPlayers) return { error: 'Room is full.' };
    if (!['easy', 'medium', 'hard'].includes(level)) level = 'medium';
    const used = new Set(this.s.players.map((p) => p.name));
    const base = BOT_NAMES.find((n) => !used.has(n)) || 'Bot';
    const p = {
      id: 'b_' + token(4), token: token(), name: this.uniqueName(base), isBot: true, botLevel: level,
      score: 0, rack: [], connected: true, clockMs: 0, skipNext: false, stats: newStats(), joinedAt: now(),
    };
    this.s.players.push(p);
    return { player: p };
  }

  reconnect(id, tok) {
    const p = this.player(id);
    if (!p || (p.isBot && !p.takenOver) || p.token !== tok) return null;
    this.handBack(p);
    p.connected = true;
    if (this.current()?.id === p.id) this.settleHold();
    return p;
  }

  setConnected(id, val) {
    const p = this.player(id);
    if (!p || p.isBot) return;
    p.connected = val;
    if (this.current()?.id !== id || this.s.phase !== 'playing') return;
    if (!val) { if (!this.s.offlineSince) this.s.offlineSince = now(); }
    else this.settleHold();
  }

  // ── reconnect grace: while the current human player is offline their turn clock is frozen (up to RECONNECT_GRACE_MS) ──
  holdInfo() {
    const s = this.s;
    if (!s.offlineSince || s.phase !== 'playing' || s.paused) return null;
    const left = RECONNECT_GRACE_MS - (s.graceUsedMs || 0) - (now() - s.offlineSince);
    return left > 0 ? { since: s.offlineSince, graceLeftMs: left } : null;
  }

  /** Fold the offline time (capped by the grace budget) back into the deadline / chess clock. */
  settleHold() {
    const s = this.s;
    if (!s.offlineSince) return;
    const credit = Math.max(0, Math.min(now() - s.offlineSince, RECONNECT_GRACE_MS - (s.graceUsedMs || 0)));
    s.graceUsedMs = (s.graceUsedMs || 0) + credit;
    if (s.turnDeadline) s.turnDeadline += credit;
    s.turnStartedAt += credit;
    const cur = this.current();
    s.offlineSince = cur && !cur.isBot && !cur.connected && s.phase === 'playing' ? now() : null;
  }

  updateSettings(partial) {
    // Most rules lock once the game starts; cosmetic/visibility toggles can change any time.
    if (this.s.phase === 'lobby') {
      this.s.settings = sanitizeSettings({ ...this.s.settings, ...partial }, this.s.settings);
      if (this.s.players.length > MAX_PLAYERS) this.s.settings.sixPlayers = true; // never strand seated players
    } else {
      const live = {};
      for (const k of ['livePreview', 'spectators', 'revealUnseen', 'tileInfo']) if (k in partial) live[k] = partial[k];
      this.s.settings = sanitizeSettings({ ...this.s.settings, ...live }, this.s.settings);
    }
  }

  /** Remove (lobby) or kick (mid-game: tiles go back to the bag). */
  kick(id) {
    const idx = this.s.players.findIndex((p) => p.id === id);
    if (idx < 0) return { error: 'No such player.' };
    // Once the game is over the result is final: removing someone must not re-score it.
    if (['lobby', 'ended'].includes(this.s.phase)) { this.s.players.splice(idx, 1); return { ok: true }; }
    const wasDrawing = this.s.phase === 'draw';
    if (this.s.pending && this.s.pending.playerId === id) this.revertPending();
    const p = this.s.players[idx];
    this.s.bag.push(...p.rack);
    shuffle(this.s.bag);
    const wasCurrent = idx === this.s.turnIndex;
    this.s.players.splice(idx, 1);
    this.s.snapshots = [];
    this.pushHistory({ type: 'kick', playerId: id, name: p.name, score: 0 });
    // A draw's eligible/results arrays refer to player IDs. Never resolve a stale
    // opening draw after removing a participant.
    if (this.s.players.length < 2) {
      // A challenge move is tentative until accepted/finalized. Do not leave its
      // tiles on the board if removing another player ends the match.
      if (this.s.pending) this.revertPending();
      this.s.draw = null;
      this.endGame('forfeit', null);
      return { ok: true };
    }
    if (wasDrawing) { this.startDraw(); return { ok: true }; }
    if (this.s.phase === 'ended') return { ok: true };
    if (idx < this.s.turnIndex) this.s.turnIndex--;
    if (wasCurrent) {
      // step back one seat so advance() lands on the next player and honours a pending lost turn
      this.s.turnIndex = (idx - 1 + this.s.players.length) % this.s.players.length;
      this.advance();
    }
    return { ok: true };
  }

  takeOver(id, level = 'medium') {
    const p = this.player(id);
    if (!p || p.isBot) return { error: 'No such human player.' };
    p.isBot = true;
    p.botLevel = ['easy', 'medium', 'hard'].includes(level) ? level : 'medium';
    p.connected = true;
    p.takenOver = true; // the human can still come back with their token or recovery code
    return { ok: true };
  }

  /** A human returns to a seat a bot was minding. */
  handBack(p) {
    if (!p.takenOver) return;
    p.isBot = false; p.botLevel = null; p.takenOver = false;
  }

  // ───────────────────────────── start / opening draw ─────────────────────────────
  start() {
    if (this.s.phase !== 'lobby') return { error: 'Already started.' };
    if (this.s.players.length < 2) return { error: 'Need at least 2 players (add a bot for solo play).' };
    Object.assign(this.s, {
      bag: createBag(), board: emptyBoard(), history: [], scorelessStreak: 0, lastMove: null,
      moveCounter: 0, pending: null, end: null, snapshots: [], paused: false,
    });
    for (const p of this.s.players) {
      Object.assign(p, { score: 0, rack: [], skipNext: false, stats: newStats(),
        clockMs: this.s.settings.chessMinutes * 60000 });
    }
    if (this.s.settings.openingDraw) this.startDraw();
    else this.deal(shuffle([...this.s.players]));
    return { ok: true };
  }

  startDraw(eligible = this.s.players.map((p) => p.id), round = 1, prevRounds = []) {
    this.s.phase = 'draw';
    this.s.draw = { startedAt: now(), round, eligible, results: {}, complete: false, rounds: prevRounds, message: round > 1 ? 'Tie! Tied players draw again.' : '' };
  }

  drawOpening(id) {
    const d = this.s.draw;
    if (this.s.phase !== 'draw' || !d || d.complete) return { error: 'Not drawing now.' };
    if (!d.eligible.includes(id)) return { error: 'You are not in this draw.' };
    if (d.results[id]) return { error: 'Already drawn.' };
    const taken = new Set(Object.values(d.results).map((t) => t.id));
    const avail = this.s.bag.filter((t) => !taken.has(t.id));
    const tile = avail[randomInt(avail.length)];
    d.results[id] = tile;
    this.fx('bag', { playerId: id });
    if (d.eligible.every((pid) => d.results[pid])) d.complete = true;
    return { ok: true, tile };
  }

  /** Called by the server shortly after the draw completes (so players see results). */
  resolveDraw() {
    const d = this.s.draw;
    if (this.s.phase !== 'draw' || !d || !d.complete) return;
    const rank = (t) => (t.letter === '?' ? -1 : t.letter.charCodeAt(0) - 65);
    const best = Math.min(...d.eligible.map((id) => rank(d.results[id])));
    const tied = d.eligible.filter((id) => rank(d.results[id]) === best);
    const rounds = [...d.rounds, { round: d.round, results: Object.fromEntries(Object.entries(d.results).map(([k, t]) => [k, t.letter])) }];
    if (tied.length > 1) { this.startDraw(tied, d.round + 1, rounds); return; }
    const winnerIdx = this.s.players.findIndex((p) => p.id === tied[0]);
    const order = [...this.s.players.slice(winnerIdx), ...this.s.players.slice(0, winnerIdx)];
    this.s.draw = { ...d, rounds, winnerId: tied[0] };
    this.deal(order);
  }

  deal(order) {
    this.s.players = order;
    shuffle(this.s.bag);
    for (const p of this.s.players) this.refill(p);
    this.s.phase = 'playing';
    this.s.turnIndex = 0;
    this.fx('bag', {});
    this.startTurn();
  }

  refill(p) {
    while (p.rack.length < RACK_SIZE && this.s.bag.length) p.rack.push(this.s.bag.pop());
  }

  // ───────────────────────────── clocks ─────────────────────────────
  startTurn() {
    const t = now();
    this.s.turnStartedAt = t;
    this.s.graceUsedMs = 0;
    const cp = this.current();
    this.s.offlineSince = cp && !cp.isBot && !cp.connected ? t : null;
    this.s.turnDeadline = this.s.settings.timer === 'turn' ? t + this.s.settings.turnSeconds * 1000 : null;
    this.fx('turn', { playerId: this.current()?.id });
  }

  /** Charge elapsed time to the current player's chess clock. */
  commitClock() {
    this.settleHold();
    const p = this.current();
    const t = now();
    if (p && this.s.settings.timer === 'chess' && this.s.phase === 'playing' && !this.s.paused) {
      p.clockMs -= t - this.s.turnStartedAt;
    }
    this.s.turnStartedAt = t;
  }

  clockFor(p) {
    const running = this.s.settings.timer === 'chess' && this.s.phase === 'playing' && !this.s.paused && p === this.current();
    const hold = running ? this.holdInfo() : null;
    return p.clockMs - (running ? (hold ? hold.since : now()) - this.s.turnStartedAt : 0);
  }

  setPaused(paused) {
    if (!['playing', 'challenge'].includes(this.s.phase) || this.s.paused === paused) return;
    if (paused) {
      this.commitClock(); // also settles any reconnect hold
      this.s.paused = true;
      this.s.pausedAt = now();
    } else {
      const delta = now() - (this.s.pausedAt || now());
      this.s.paused = false;
      this.s.turnStartedAt = now();
      if (this.s.turnDeadline) this.s.turnDeadline += delta;
      if (this.s.pending) this.s.pending.endsAt += delta;
    }
  }

  /** Periodic housekeeping. Returns true if state changed. */
  tick() {
    if (this.s.paused) return false;
    const t = now();
    if (this.s.phase === 'challenge' && this.s.pending && t >= this.s.pending.endsAt) {
      this.finalizePlay(this.s.pending);
      return true;
    }
    const cur = this.current();
    if (this.s.offlineSince && (!cur || cur.isBot || cur.connected)) this.settleHold();
    if (this.s.offlineSince && !this.holdInfo()) this.settleHold(); // grace used up: charge the remaining time normally
    if (this.holdInfo()) return false; // frozen while the current player reconnects
    if (this.s.phase === 'playing' && this.s.turnDeadline && t >= this.s.turnDeadline) {
      const p = this.current();
      if (p) { this.pass(p.id, 'timeout'); return true; }
    }
    return false;
  }

  // ───────────────────────────── snapshots / undo ─────────────────────────────
  snapshot() {
    const s = this.s;
    s.snapshots.push(JSON.stringify({
      board: s.board, bag: s.bag, turnIndex: s.turnIndex, historyLen: s.history.length, scorelessStreak: s.scorelessStreak,
      lastMove: s.lastMove, moveCounter: s.moveCounter,
      players: s.players.map((p) => ({ id: p.id, score: p.score, rack: p.rack, clockMs: p.clockMs, skipNext: p.skipNext, stats: p.stats })),
    }));
    if (s.snapshots.length > 30) s.snapshots.shift();
  }

  /** Undo the last turn. Bot turns after it are undone too, otherwise the bot would simply replay a second later. */
  undo() {
    let raw = this.s.snapshots.pop();
    if (!raw) return { error: 'Nothing to undo.' };
    let snap = JSON.parse(raw);
    const human = this.s.players.some((p) => !p.isBot);
    while (human && this.s.snapshots.length && this.s.players[snap.turnIndex]?.isBot) {
      raw = this.s.snapshots.pop();
      snap = JSON.parse(raw);
    }
    Object.assign(this.s, {
      board: snap.board, bag: snap.bag, turnIndex: snap.turnIndex,
      history: snap.history || this.s.history.slice(0, snap.historyLen),
      scorelessStreak: snap.scorelessStreak, lastMove: snap.lastMove, moveCounter: snap.moveCounter,
      pending: null, end: null, phase: 'playing',
    });
    for (const sp of snap.players) {
      const p = this.player(sp.id);
      if (p) Object.assign(p, { score: sp.score, rack: sp.rack, clockMs: sp.clockMs, skipNext: sp.skipNext, stats: sp.stats });
    }
    if (this.s.turnIndex >= this.s.players.length) this.s.turnIndex = 0;
    this.startTurn();
    if (this.s.paused) this.s.pausedAt = now();
    this.fx('undo', {});
    return { ok: true };
  }

  // ───────────────────────────── turn actions ─────────────────────────────
  canAct(id) {
    if (this.s.phase !== 'playing') return 'Not accepting moves right now.';
    if (this.s.paused) return 'Game is paused.';
    if (this.current()?.id !== id) return "It's not your turn.";
    return null;
  }

  /** Turn raw client input into placements backed by real rack tiles. -> { placements, used } | { error } */
  parsePlacements(p, rawPlacements) {
    if (!Array.isArray(rawPlacements) || !rawPlacements.length) return { error: 'Place some tiles first.' };
    const used = new Set();
    const placements = [];
    if (rawPlacements.length > RACK_SIZE) return { error: 'You cannot play more tiles than your rack holds.' };
    for (const rp of rawPlacements) {
      if (!rp || typeof rp !== 'object' || Array.isArray(rp)) return { error: 'Invalid tile placement.' };
      if (!Number.isInteger(rp.r) || !Number.isInteger(rp.c) || rp.r < 0 || rp.c < 0 || rp.r >= 15 || rp.c >= 15)
        return { error: 'Tile position is outside the board.' };
      const tile = p.rack.find((t) => t.id === rp.tileId);
      if (!tile || used.has(tile.id)) return { error: 'Those tiles are not on your rack.' };
      used.add(tile.id);
      const blank = tile.letter === '?';
      const letter = blank ? String(rp.letter || '').toUpperCase() : tile.letter;
      if (!/^[A-Z]$/.test(letter)) return { error: 'Choose a letter for your blank.' };
      placements.push({ r: rp.r | 0, c: rp.c | 0, letter, value: blank ? 0 : tile.value, blank, tileId: tile.id });
    }
    return { placements, used };
  }

  /** Live validity for the phone preview (Strict mode only: in Challenge mode it would give bluffs away). */
  checkPlay(id, rawPlacements) {
    if (this.s.settings.mode !== 'strict' || !this.s.settings.livePreview) return { error: 'Live checking is off.' };
    const err = this.canAct(id);
    if (err) return { error: err };
    const parsed = this.parsePlacements(this.current(), rawPlacements);
    if (parsed.error) return parsed;
    const ev = evaluateMove(this.s.board, parsed.placements);
    if (!ev.ok) return { error: ev.error };
    return { ok: true, invalid: [...new Set(ev.words.map((w) => w.word).filter((w) => !this.dict.has(w)))] };
  }

  play(id, rawPlacements) {
    const err = this.canAct(id);
    if (err) return { error: err };
    const p = this.current();
    const parsed = this.parsePlacements(p, rawPlacements);
    if (parsed.error) return parsed;
    const { placements, used } = parsed;
    const ev = evaluateMove(this.s.board, placements);
    if (!ev.ok) return { error: ev.error };
    const invalid = ev.words.map((w) => w.word).filter((w) => !this.dict.has(w));
    if (this.s.settings.mode === 'strict' && invalid.length)
      return { error: `Not in dictionary: ${[...new Set(invalid)].join(', ')}`, invalid };

    this.snapshot();
    const durationMs = now() - this.s.turnStartedAt;
    this.commitClock();
    const rackBefore = clone(p.rack);
    const boardBefore = clone(this.s.board);
    p.rack = p.rack.filter((t) => !used.has(t.id));
    const n = ++this.s.moveCounter;
    for (const pl of placements) {
      this.s.board[pl.r][pl.c] = { letter: pl.letter, value: pl.value, blank: pl.blank, id: pl.tileId, n, by: p.id };
    }
    const pending = { playerId: p.id, placements, ev, invalid, rackBefore, boardBefore, durationMs, n, accepted: [] };
    if (this.s.settings.mode === 'challenge') {
      pending.endsAt = now() + this.s.settings.challengeSeconds * 1000;
      this.s.pending = pending;
      this.s.phase = 'challenge';
      this.fx('place', { playerId: p.id, count: placements.length, tentative: true });
      this.fx('challengeOpen', { playerId: p.id });
      return { ok: true, pending: true };
    }
    this.finalizePlay(pending);
    return { ok: true };
  }

  finalizePlay(pending, extra = {}) {
    const p = this.player(pending.playerId);
    if (!p) { this.s.pending = null; this.s.phase = 'playing'; return; }
    const { ev, placements, invalid } = pending;
    p.score += ev.score + (extra.bonus || 0);
    this.refill(p);
    p.stats.turns++;
    p.stats.totalTimeMs += pending.durationMs;
    if (ev.bingo) p.stats.bingos++;
    if (invalid.length) p.stats.bluffs++;
    const entry = this.pushHistory({
      type: 'play', playerId: p.id, name: p.name, n: pending.n, coord: ev.coord, score: ev.score,
      bonus: extra.bonus || 0, bingo: ev.bingo, tilesPlayed: placements.length, durationMs: pending.durationMs,
      words: ev.words.map((w) => ({
        word: w.word, score: w.score, isMain: w.isMain, dir: w.dir, detail: w.detail,
        cells: w.cells.map(({ r, c }) => [r, c]),
      })),
      placed: placements.map(({ r, c }) => [r, c]),
      bingoBonus: ev.bingo ? BINGO_BONUS : 0,
      challenged: extra.challengedBy ? { by: extra.challengedBy, upheld: true } : null,
      bluff: invalid.length > 0, isBot: p.isBot,
    });
    this.s.lastMove = {
      n: pending.n, i: entry.i, playerId: p.id, score: ev.score, bingo: ev.bingo, coord: ev.coord,
      word: ev.words.find((w) => w.isMain)?.word,
      cells: placements.map(({ r, c }) => ({ r, c })),
      wordCells: (ev.words.find((w) => w.isMain)?.cells || []).map(({ r, c }) => ({ r, c })),
    };
    this.s.pending = null;
    this.s.phase = 'playing';
    this.s.scorelessStreak = ev.score > 0 ? 0 : this.s.scorelessStreak + 1;
    this.fx('place', { playerId: p.id, count: placements.length, score: ev.score });
    if (ev.bingo) this.fx('bingo', { playerId: p.id });
    if (!p.isBot) this.scheduleAnalysis(entry, pending.boardBefore, pending.rackBefore);
    if (p.rack.length === 0 && this.s.bag.length === 0) { this.endGame('out', p.id); return; }
    this.advance();
  }

  revertPending() {
    const pd = this.s.pending;
    if (!pd) return;
    const p = this.player(pd.playerId);
    for (const pl of pd.placements) this.s.board[pl.r][pl.c] = null;
    if (p) p.rack = pd.rackBefore;
    this.s.pending = null;
    this.s.phase = 'playing';
  }

  challenge(challengerId) {
    const pd = this.s.pending;
    if (this.s.phase !== 'challenge' || !pd) return { error: 'Nothing to challenge.' };
    if (challengerId === pd.playerId) return { error: "You can't challenge yourself." };
    const ch = this.player(challengerId);
    const active = this.player(pd.playerId);
    if (!ch) return { error: 'Unknown player.' };
    const words = pd.ev.words.map((w) => w.word);
    if (pd.invalid.length) {
      // Successful challenge: tiles go back, turn forfeited.
      ch.stats.challengesWon++;
      if (active) { active.stats.bluffsCaught++; active.stats.turns++; active.stats.totalTimeMs += pd.durationMs; }
      this.revertPending();
      this.pushHistory({
        type: 'challenged', playerId: pd.playerId, name: active?.name, score: 0, coord: pd.ev.coord,
        words: pd.ev.words.map((w) => ({ word: w.word, score: w.score, valid: !pd.invalid.includes(w.word) })),
        challengerId, challengerName: ch.name,
      });
      this.s.lastMove = null;
      this.s.scorelessStreak++;
      this.fx('challengeResult', { success: true, challengerId, playerId: pd.playerId, invalid: pd.invalid });
      this.advance();
      return { ok: true, success: true, invalid: pd.invalid };
    }
    ch.stats.challengesLost++;
    let bonus = 0;
    if (this.s.settings.challengePenalty === 'double') ch.skipNext = true;
    else bonus = 5;
    this.fx('challengeResult', { success: false, challengerId, playerId: pd.playerId, words });
    this.finalizePlay(pd, { bonus, challengedBy: ch.name });
    return { ok: true, success: false };
  }

  acceptPlay(id) {
    const pd = this.s.pending;
    if (this.s.phase !== 'challenge' || !pd || id === pd.playerId) return { error: 'Nothing to accept.' };
    if (!pd.accepted.includes(id)) pd.accepted.push(id);
    const others = this.s.players.filter((p) => p.id !== pd.playerId && (p.isBot || p.connected));
    if (others.every((p) => pd.accepted.includes(p.id))) this.finalizePlay(pd);
    return { ok: true };
  }

  exchange(id, tileIds) {
    const err = this.canAct(id);
    if (err) return { error: err };
    if (this.s.bag.length < RACK_SIZE) return { error: `Can't exchange: fewer than ${RACK_SIZE} tiles in the bag.` };
    const p = this.current();
    const ids = [...new Set(Array.isArray(tileIds) ? tileIds : [])];
    if (!ids.length) return { error: 'Select tiles to exchange.' };
    const out = p.rack.filter((t) => ids.includes(t.id));
    if (out.length !== ids.length) return { error: 'Those tiles are not on your rack.' };
    this.snapshot();
    const durationMs = now() - this.s.turnStartedAt;
    this.commitClock();
    p.rack = p.rack.filter((t) => !ids.includes(t.id));
    for (let i = 0; i < out.length; i++) p.rack.push(this.s.bag.pop());
    this.s.bag.push(...out);
    shuffle(this.s.bag);
    p.stats.turns++;
    p.stats.totalTimeMs += durationMs;
    this.pushHistory({ type: 'exchange', playerId: p.id, name: p.name, count: out.length, score: 0, durationMs });
    this.s.scorelessStreak++;
    this.fx('bag', { playerId: p.id });
    this.advance();
    return { ok: true };
  }

  pass(id, reason = 'pass') {
    const err = this.canAct(id);
    if (err) return { error: err };
    const p = this.current();
    this.snapshot();
    const durationMs = now() - this.s.turnStartedAt;
    this.commitClock();
    p.stats.turns++;
    p.stats.totalTimeMs += durationMs;
    this.pushHistory({ type: reason === 'timeout' ? 'timeout' : reason === 'host' ? 'skip' : 'pass', playerId: p.id, name: p.name, score: 0, durationMs });
    this.s.scorelessStreak++;
    this.fx(reason === 'timeout' ? 'timeout' : 'pass', { playerId: p.id });
    this.advance();
    return { ok: true };
  }

  /** Host action: skip the current player's turn (recorded in history; counts as a scoreless turn). */
  hostSkip() {
    if (this.s.phase !== 'playing') return { error: 'Nobody can be skipped right now.' };
    if (this.s.paused) return { error: 'Resume the game first.' };
    const p = this.current();
    if (!p) return { error: 'No current player.' };
    return this.pass(p.id, 'host');
  }

  advance() {
    const n = this.s.players.length;
    for (let guard = 0; guard < n + 1; guard++) {
      if (this.s.scorelessStreak >= this.scorelessLimit) { this.endGame('scoreless', null); return; }
      this.s.turnIndex = (this.s.turnIndex + 1) % n;
      const p = this.current();
      if (!p.skipNext) break;
      p.skipNext = false;
      this.pushHistory({ type: 'lostTurn', playerId: p.id, name: p.name, score: 0 });
      this.s.scorelessStreak++;
    }
    this.s.phase = 'playing';
    this.s.pending = null;
    this.startTurn();
  }

  pushHistory(e) {
    const entry = { i: this.s.history.length + 1, ts: now(), ...e };
    this.s.history.push(entry);
    return entry;
  }

  // ───────────────────────────── bots ─────────────────────────────
  botTurn() {
    const p = this.current();
    if (!p || !p.isBot || this.s.phase !== 'playing' || this.s.paused) return;
    const mv = chooseBotMove(this.s.board, p.rack, this.dict, p.botLevel);
    if (mv) {
      const r = this.play(p.id, mv.placements.map(({ r, c, letter, tileId }) => ({ r, c, letter, tileId })));
      if (r.ok) return;
    }
    if (this.s.bag.length >= RACK_SIZE) this.exchange(p.id, chooseExchange(p.rack));
    else this.pass(p.id);
  }

  /** Should bot `id` challenge the pending play? */
  botWantsChallenge(id) {
    const b = this.player(id);
    const pd = this.s.pending;
    if (!b || !b.isBot || !pd || !pd.invalid.length) return false;
    const chance = { easy: 0.25, medium: 0.6, hard: 1 }[b.botLevel] ?? 0.5;
    return Math.random() < chance;
  }

  // ───────────────────────────── analysis ─────────────────────────────
  scheduleAnalysis(entry, boardBefore, rackBefore) {
    if (!this.dict.size) return;
    if (typeof this.onAnalyze === 'function') { this.onAnalyze(entry, boardBefore, rackBefore); return; }
    setTimeout(() => {
      try {
        const best = bestMove(boardBefore, rackBefore, this.dict, { timeLimitMs: 3000 });
        if (best) {
          const main = best.words.find((w) => w.isMain);
          const h = this.s.history.find((x) => x.i === entry.i && x.ts === entry.ts);
          if (h) h.best = { score: best.score, word: main?.word, coord: best.coord, bingo: best.bingo };
          if (this.s.end) this.s.end.awards = this.computeAwards();
          this.changed();
        }
      } catch (e) { console.warn('analysis failed', e); }
    }, 30);
  }

  // ───────────────────────────── end game ─────────────────────────────
  forceEnd() {
    if (!['playing', 'challenge'].includes(this.s.phase)) return { error: 'No game in progress.' };
    if (this.s.pending) this.revertPending();
    this.endGame('host', null);
    return { ok: true };
  }

  endGame(reason, outPlayerId) {
    this.commitClock();
    this.s.phase = 'ended';
    this.s.pending = null;
    this.s.turnDeadline = null;
    const st = this.s.players.map((p) => {
      const rackSum = rackValue(p.rack);
      const pre = p.score;
      let overtime = 0;
      if (this.s.settings.timer === 'chess' && p.clockMs < 0)
        overtime = Math.ceil(-p.clockMs / 60000) * this.s.settings.overtimePenalty;
      return { id: p.id, name: p.name, isBot: p.isBot, pre, rackSum, rack: p.rack.map((t) => t.letter), overtime, bonus: 0 };
    });
    const out = st.find((x) => x.id === outPlayerId);
    if (out) out.bonus = st.filter((x) => x !== out).reduce((s, x) => s + x.rackSum, 0);
    for (const x of st) {
      x.final = x.pre - (x === out ? 0 : x.rackSum) + x.bonus - x.overtime;
      this.player(x.id).score = x.final;
    }
    st.sort((a, b) => b.final - a.final || b.pre - a.pre);
    const winnerIds = st.filter((x) => x.final === st[0].final && x.pre === st[0].pre).map((x) => x.id); // >1 = a true tie
    this.s.end = { reason, scorelessLimit: this.scorelessLimit, outPlayerId, standings: st, winnerId: st[0]?.id, winnerIds, endedAt: now(), awards: null };
    this.s.end.awards = this.computeAwards();
    this.s.end.matchHistory = this.s.history.map(lightEntry);
    this.fx('gameOver', { winnerId: st[0]?.id });
  }

  computeAwards() {
    const H = this.s.history;
    const plays = H.filter((h) => h.type === 'play');
    const byScore = [...plays].sort((a, b) => b.score - a.score);
    const hw = byScore[0];
    let bestCross = null;
    for (const h of plays) for (const w of h.words) if (!w.isMain && (!bestCross || w.score > bestCross.score))
      bestCross = { name: h.name, word: w.word, score: w.score };
    const P = this.s.players;
    const maxBy = (f) => {
      const c = P.map((p) => ({ name: p.name, v: f(p) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
      return c[0] || null;
    };
    const speed = P.filter((p) => !p.isBot && p.stats.turns > 0)
      .map((p) => ({ name: p.name, avgMs: p.stats.totalTimeMs / p.stats.turns }))
      .sort((a, b) => a.avgMs - b.avgMs)[0] || null;
    const missed = H.filter((h) => h.best && !h.isBot && h.best.score > (h.score || 0))
      .map((h) => ({ name: h.name, turn: h.i, played: h.words?.find((w) => w.isMain)?.word || h.type, playedScore: h.score || 0,
        bestWord: h.best.word, bestScore: h.best.score, coord: h.best.coord, diff: h.best.score - (h.score || 0) }))
      .sort((a, b) => b.diff - a.diff).slice(0, 3);
    return {
      highestWord: hw ? { name: hw.name, word: hw.words.find((w) => w.isMain)?.word, score: hw.score, bingo: hw.bingo } : null,
      bestCross,
      bingos: P.map((p) => ({ name: p.name, count: p.stats.bingos })),
      sharpestChallenger: this.s.settings.mode === 'challenge' ? maxBy((p) => p.stats.challengesWon) : null,
      biggestBluffer: this.s.settings.mode === 'challenge' ? maxBy((p) => p.stats.bluffs) : null,
      speedDemon: speed,
      missed,
    };
  }

  /** Same players and rules, straight into a new game. */
  rematch() {
    if (this.s.phase !== 'ended') return { error: 'Finish this game first.' };
    if (this.s.players.length < 2) return { error: 'Need at least 2 players for a rematch.' };
    this.resetToLobby();
    return this.start();
  }

  resetToLobby() {
    Object.assign(this.s, {
      phase: 'lobby', bag: [], board: emptyBoard(), history: [], pending: null, end: null, draw: null,
      lastMove: null, snapshots: [], paused: false, turnDeadline: null, scorelessStreak: 0,
    });
    for (const p of this.s.players) Object.assign(p, { score: 0, rack: [], skipNext: false, stats: newStats() });
  }

  // ───────────────────────────── views ─────────────────────────────
  publicState() {
    const s = this.s;
    const cur = this.current();
    let unseen = null;
    if (s.settings.revealUnseen && s.bag.length === 0 && ['playing', 'challenge'].includes(s.phase)) {
      unseen = s.players.flatMap((p) => p.rack.map((t) => t.letter)).sort();
    }
    // Tile tracker: every tile not yet on the board (bag + all racks). Public information; phones subtract their own rack.
    let remaining = null;
    if (s.settings.tileInfo === 'full') {
      remaining = Object.fromEntries(Object.entries(DISTRIBUTION).map(([l, d]) => [l, d.count]));
      for (const row of s.board) for (const cell of row) if (cell) remaining[cell.blank ? '?' : cell.letter]--;
    }
    return {
      roomCode: s.roomCode,
      phase: s.phase,
      settings: s.settings,
      remaining,
      serverNow: now(),
      players: s.players.map((p) => ({
        id: p.id, name: p.name, isBot: p.isBot, botLevel: p.botLevel, score: p.score, rackCount: p.rack.length,
        connected: p.isBot || p.connected, takenOver: !!p.takenOver, clockMs: s.settings.timer === 'chess' && s.phase !== 'lobby' ? this.clockFor(p) : null,
        skipNext: p.skipNext,
      })),
      turnIndex: s.turnIndex,
      currentPlayerId: ['playing', 'challenge'].includes(s.phase) ? cur?.id : null,
      board: s.board.map((row) => row.map((t) => (t ? { letter: t.letter, value: t.value, blank: t.blank, n: t.n } : null))),
      bagCount: s.settings.tileInfo === 'hidden' ? null : s.bag.length,
      canExchange: s.bag.length >= RACK_SIZE,
      lastMove: s.lastMove,
      history: s.history.slice(-80),
      scorelessStreak: s.scorelessStreak,
      scorelessLimit: this.scorelessLimit,
      maxPlayers: this.maxPlayers,
      paused: s.paused,
      turnDeadline: s.turnDeadline,
      turnStartedAt: s.turnStartedAt,
      hold: this.holdInfo(),
      canUndo: s.snapshots.length > 0 && s.phase !== 'lobby' && s.phase !== 'draw',
      pending: s.pending ? {
        playerId: s.pending.playerId, endsAt: s.pending.endsAt, score: s.pending.ev.score, coord: s.pending.ev.coord,
        words: s.pending.ev.words.map((w) => ({ word: w.word, score: w.score })), cells: s.pending.placements.map(({ r, c }) => ({ r, c })),
        accepted: s.pending.accepted,
      } : null,
      draw: s.draw ? {
        round: s.draw.round, eligible: s.draw.eligible, complete: s.draw.complete, message: s.draw.message, winnerId: s.draw.winnerId,
        results: Object.fromEntries(Object.entries(s.draw.results).map(([k, t]) => [k, t.letter])), rounds: s.draw.rounds,
      } : null,
      unseen,
      end: s.end,
    };
  }

  privateState(id) {
    const p = this.player(id);
    if (!p) return null;
    return { you: { id: p.id, name: p.name, skipNext: p.skipNext }, rack: p.rack };
  }
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { socket, emit, useConnection, syncClock, useNow, storage, fmtClock, vibrate } from '../socket.js';
import { BOARD_SIZE } from '@shared/boardConfig.js';
import { evaluateMove } from '@shared/scoring.js';
import { useKeepAwake } from '../keepAwake.js';
import AudioEngine from './AudioEngine.js';
import Icon from '../icons.jsx';
import InteractiveBoardViewport from './InteractiveBoardViewport.jsx';
import { THEMES, getTheme, applyTheme } from '../theme.js';
import { setLookupRoom } from '../lookupClient.js';
import BlankPicker from './BlankPicker.jsx';
import TileTracker from './TileTracker.jsx';
import TileRack from './TileRack.jsx';
import AwardsModal from './AwardsModal.jsx';
import { JoinForm } from './Lobby.jsx';
import TileWord from './TileWord.jsx';
import WordPanel from './WordPanel.jsx';
import HistoryList from './HistoryList.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import ScoreBreakdown from './ScoreBreakdown.jsx';
import { wordsAt } from '@shared/boardWords.js';

const SESSION_KEY = 'scrabble.session';
const PENDING_KEY = 'scrabble.pending';

function StatusPill({ status, onReconnect, compact = false }) {
  // While everything is fine a dot is enough; the header needs the space for name and score.
  if (compact && status === 'connected') return <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" role="status" aria-label="Online" title="Online" />;
  const map = { connected: ['bg-emerald-500', 'Online'], connecting: ['bg-amber-500', 'Connecting'], offline: ['bg-rose-600', 'Offline'] };
  const [cls, label] = map[status];
  return (
    <button className={`rounded-full px-2.5 py-1 text-xs font-bold text-white ${cls}`} onClick={status !== 'connected' ? onReconnect : undefined}>
      {label}{status !== 'connected' && ', tap to retry'}
    </button>
  );
}

export default function PlayerView() {
  const conn = useConnection();
  const params = new URLSearchParams(window.location.search);
  const roomParam = (params.get('room') || '').toUpperCase();
  const [session, setSession] = useState(() => storage.get(SESSION_KEY));
  const [joined, setJoined] = useState(false);
  const [joinError, setJoinError] = useState('');
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState(null);
  const [priv, setPriv] = useState(null);
  const [order, setOrder] = useState([]);
  const [pending, setPending] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [theme, setTheme] = useState(getTheme);
  useEffect(() => { applyTheme(theme); }, [theme]);
  const vp = useRef(null);                 // InteractiveBoardViewport imperative API
  const [resetKey, setResetKey] = useState(0); // bumping this eases the board back to 1.0x
  const [picker, setPicker] = useState(null);  // inline blank-letter popover { tile?, spot?, edit?, anchor }
  const [glance, setGlance] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [modal, setModal] = useState(null); // {type:'blank', tile} | {type:'swap'} | {type:'menu'}
  const [swapSel, setSwapSel] = useState(new Set());
  const [msg, setMsg] = useState(null);
  const [shake, setShake] = useState(false);
  const [keepAwake, setKeepAwake] = useState(() => storage.get('scrabble.keepAwake') ?? false);
  const [turnSound, setTurnSound] = useState(() => storage.get('scrabble.turnSound') ?? false);
  const [sending, setSending] = useState(false);
  const [botSeat, setBotSeat] = useState(false);  // the host handed this seat to a bot
  const [check, setCheck] = useState(null);       // live validity { key, invalid:[] }
  const [sortMode, setSortMode] = useState('az');
  const [inspect, setInspect] = useState(null);   // { words:[{dir,word,cells}], idx, entry? } — empty words = search mode
  const [confirm, setConfirm] = useState(null);   // { title, message, label, danger, run }
  const [superseded, setSuperseded] = useState(false); // this seat was opened on another device
  const supersededRef = useRef(false);
  const restoredPending = useRef(false);
  const [autoGlance, setAutoGlance] = useState(() => storage.get('scrabble.autoGlance') ?? true);
  const now = useNow(250);
  useKeepAwake(keepAwake);

  const me = priv?.you?.id || session?.playerId;
  const myTurn = state && state.currentPlayerId === me && state.phase === 'playing';
  const board = state?.board;

  // ── join / auto-reconnect ──
  const join = useCallback(async (roomCode, name, recoveryCode) => {
    supersededRef.current = false; setSuperseded(false); setBotSeat(false);
    setBusy(true);
    const s = storage.get(SESSION_KEY);
    const sameRoom = s && s.roomCode === roomCode;
    const r = await emit('player:join', { roomCode, name, playerId: sameRoom ? s.playerId : undefined, reconnectToken: sameRoom ? s.reconnectToken : undefined, recoveryCode });
    setBusy(false);
    if (r.error) { setJoinError(r.error); setJoined(false); return false; }
    const ns = { roomCode: r.roomCode, playerId: r.playerId, reconnectToken: r.reconnectToken, name: r.name };
    storage.set(SESSION_KEY, ns);
    setSession(ns);
    setJoined(true);
    setJoinError('');
    if (roomParam !== r.roomCode) window.history.replaceState(null, '', `/play?room=${r.roomCode}`);
    return true;
  }, [roomParam]);

  useEffect(() => {
    const onConnect = () => {
      if (supersededRef.current) return; // another device owns the seat: don't fight over it
      const s = storage.get(SESSION_KEY);
      if (s && (!roomParam || roomParam === s.roomCode)) join(s.roomCode, s.name);
    };
    socket.on('connect', onConnect);
    if (socket.connected) onConnect();
    const onState = (st) => { syncClock(st.serverNow); setState(st); setLookupRoom(st); };
    const onPriv = (p) => setPriv(p);
    const onKicked = () => { storage.del(SESSION_KEY); setSession(null); setJoined(false); setJoinError('You were removed from the game by the host.'); };
    const onReplaced = () => { supersededRef.current = true; setSuperseded(true); };
    const onTakenOver = () => { supersededRef.current = true; setBotSeat(true); };
    socket.on('takenOver', onTakenOver);
    socket.on('state', onState);
    socket.on('private', onPriv);
    socket.on('kicked', onKicked);
    socket.on('replaced', onReplaced);
    return () => { socket.off('takenOver', onTakenOver); socket.off('connect', onConnect); socket.off('state', onState); socket.off('private', onPriv); socket.off('kicked', onKicked); socket.off('replaced', onReplaced); };
  }, [join, roomParam]);

  // ── rack order sync ──
  const rack = priv?.rack || [];
  useEffect(() => {
    setOrder((prev) => {
      const ids = rack.map((t) => t.id);
      const kept = prev.filter((id) => ids.includes(id));
      return [...kept, ...ids.filter((id) => !kept.includes(id))];
    });
    setPending((prev) => prev.filter((p) => rack.some((t) => t.id === p.tileId)));
  }, [priv]); // eslint-disable-line react-hooks/exhaustive-deps
  // drop pending tiles that collide with newly placed board tiles
  useEffect(() => { if (board) setPending((prev) => prev.filter((p) => !board[p.r][p.c])); }, [board]);

  // Keep an unsubmitted placement across page refreshes (phone locked, tab reloaded).
  useEffect(() => {
    if (!priv?.you?.id || !state || restoredPending.current) return;
    restoredPending.current = true;
    const saved = storage.get(PENDING_KEY);
    if (saved && saved.roomCode === state?.roomCode && saved.playerId === priv.you.id && Array.isArray(saved.items)) {
      const items = saved.items.filter((p) => p && rack.some((t) => t.id === p.tileId) && Number.isInteger(p.r) && Number.isInteger(p.c) && !state?.board?.[p.r]?.[p.c]);
      if (items.length) setPending(items);
    }
  }, [priv, !!state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!restoredPending.current || !priv?.you?.id) return;
    if (pending.length) storage.set(PENDING_KEY, { roomCode: state?.roomCode, playerId: priv.you.id, items: pending });
    else storage.del(PENDING_KEY);
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  const orderedRack = useMemo(() => order.map((id) => rack.find((t) => t.id === id)).filter(Boolean), [order, rack]);
  const usedIds = useMemo(() => new Set(pending.map((p) => p.tileId)), [pending]);
  const pendingMap = useMemo(() => new Map(pending.map((p) => [`${p.r},${p.c}`, p])), [pending]);

  // ── your-turn / challenge haptics + auto glance ──
  const prevTurn = useRef(false);
  useEffect(() => {
    if (myTurn && !prevTurn.current) { vibrate([120, 60, 120]); if (autoGlance) setGlance(false); flash('Your turn!', 'good'); if (turnSound) { AudioEngine.unlock(); AudioEngine.chime(); } }
    if (!myTurn && prevTurn.current && autoGlance) setGlance(true);
    if (!myTurn) setMsg((m) => (m?.text === 'Your turn!' ? null : m));
    prevTurn.current = !!myTurn;
  }, [myTurn]); // eslint-disable-line react-hooks/exhaustive-deps
  // Players in another tab see whose turn it is in the tab title.
  useEffect(() => { document.title = myTurn ? '● Your turn | Scrabble' : 'Scrabble'; }, [myTurn]);
  const prevChallenge = useRef(null);
  useEffect(() => {
    const k = state?.phase === 'challenge' && state.pending && state.pending.playerId !== me ? state.pending.endsAt : null;
    if (k && k !== prevChallenge.current) vibrate([60, 40, 60, 40, 60]);
    prevChallenge.current = k;
  }, [state, me]);
  useEffect(() => { if (state && state.phase !== 'playing' && state.phase !== 'challenge') setGlance(false); }, [state?.phase]); // eslint-disable-line

  // ── aiming cursor → host ──
  useEffect(() => {
    if (!myTurn) return;
    const t = setTimeout(() => socket.emit('player:cursor', cursor || pending.length ? { ...(cursor || pending[pending.length - 1]), cells: pending.map(({ r, c }) => ({ r, c })) } : { hide: true }), 80);
    return () => clearTimeout(t);
  }, [cursor, pending, myTurn]);

  const flash = (text, kind = 'info') => setMsg({ text, kind, t: Date.now() });
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 2800); return () => clearTimeout(t); }, [msg]);
  const fail = (text) => { flash(text, 'bad'); vibrate([40, 30, 40, 30, 160]); setShake(true); setTimeout(() => setShake(false), 420); };

  // ── placement ──
  const occupied = (r, c) => !!board?.[r]?.[c] || pendingMap.has(`${r},${c}`);
  const step = (cur) => (cur.dir === 'V' ? { ...cur, r: cur.r + 1 } : { ...cur, c: cur.c + 1 });
  const nextFree = (cur) => {
    let p = { ...cur };
    while (p.r < BOARD_SIZE && p.c < BOARD_SIZE && occupied(p.r, p.c)) p = step(p);
    return p.r < BOARD_SIZE && p.c < BOARD_SIZE ? p : null;
  };
  const ensureVisible = (r, c) => vp.current?.ensureVisible(r, c);
  const centerBoardOn = (r, c) => vp.current?.zoomToCell(r, c);
  const selectEntry = (h, { zoomTo = true } = {}) => {
    const words = (h.words || []).filter((w) => w.cells?.length).map((w) => ({ dir: w.dir || 'H', word: w.word, cells: w.cells.map(([r, c]) => ({ r, c })), isMain: w.isMain }));
    if (!words.length) return false;
    const idx = Math.max(0, words.findIndex((w) => w.isMain));
    setInspect({ words, idx, entry: h });
    if (zoomTo) { setGlance(false); setTimeout(() => vp.current?.focusCells(words[idx].cells), 30); }
    return true;
  };
  const latestPlay = () => [...(state?.history || [])].reverse().find((x) => x.type === 'play');
  const centerOnLastMove = () => {
    const h = latestPlay();
    if (!h || !selectEntry(h)) flash('No previous move to jump to.', 'info');
  };
  const inspectTile = (r, c) => {
    const words = wordsAt(board, r, c);
    if (words.length) setInspect({ words, idx: 0, entry: null });
  };
  const selectedCells = useMemo(() => inspect?.words[inspect.idx]?.cells || null, [inspect]);

  const placeTileAt = (tile, spot, letter) => {
    const blank = tile.letter === '?';
    setPending((prev) => [...prev, { tileId: tile.id, r: spot.r, c: spot.c, letter: blank ? letter : tile.letter, value: blank ? 0 : tile.value, blank }]);
    let dir = cursor?.dir || spot.dir || 'H';
    if (pending.length) { const f = pending[0]; if (f.r === spot.r && f.c !== spot.c) dir = 'H'; else if (f.c === spot.c && f.r !== spot.r) dir = 'V'; }
    const nx = step({ ...spot, dir });
    if (nx.r < BOARD_SIZE && nx.c < BOARD_SIZE) { setCursor({ ...nx, dir }); ensureVisible(nx.r, nx.c); }
  };
  const placeAt = (tile, letter) => {
    const spot = cursor && nextFree(cursor);
    if (!spot) { fail(cursor ? 'No room in that direction.' : 'Tap a square on the board first.'); return; }
    placeTileAt(tile, spot, letter);
  };
  // Drag & drop: a rack tile released over a board square (cell resolved from the live transformed board rect).
  const onRackDrop = (tile, x, y) => {
    const cell = vp.current?.cellAt(x, y);
    if (!cell) return;
    if (occupied(cell.r, cell.c)) return fail('That square is taken.');
    if (tile.letter === '?') return openBlank(tile, cell);
    placeTileAt(tile, cell);
  };
  const onRackDragMove = (x, y) => {
    if (x == null) { vp.current?.hoverCell(null); vp.current?.edgePan(null); return; }
    vp.current?.hoverCell(vp.current.cellAt(x, y)); vp.current?.edgePan(x, y);
  };
  // Drag an unsubmitted tile to another empty square, or back onto the rack to recall it.
  const onDraftDrop = (from, x, y) => {
    const overRack = document.elementFromPoint(x, y)?.closest?.('[data-rack]');
    if (overRack) { setPending((prev) => prev.filter((p) => !(p.r === from.r && p.c === from.c))); return; }
    const to = vp.current?.cellAt(x, y);
    if (!to || (to.r === from.r && to.c === from.c)) return;
    if (occupied(to.r, to.c)) return fail('That square is taken.');
    setPending((prev) => prev.map((p) => (p.r === from.r && p.c === from.c ? { ...p, r: to.r, c: to.c } : p)));
    setCursor((cur) => ({ r: to.r, c: to.c, dir: cur?.dir || 'H' }));
  };
  // Inline blank picker, anchored to the target square.
  const openBlank = (tile, spot) => {
    const target = spot || (cursor && nextFree(cursor));
    if (!target) return fail(cursor ? 'No room in that direction.' : 'Tap a square on the board first.');
    const rc = vp.current?.cellRect(target.r, target.c);
    setPicker({ tile, spot: target, anchor: rc ? { x: rc.left + rc.width / 2, y: rc.top, h: rc.height } : null });
  };
  const chooseBlank = (L) => {
    const pk = picker; setPicker(null);
    if (!pk) return;
    if (pk.edit) setPending((prev) => prev.map((p) => (p.r === pk.edit.r && p.c === pk.edit.c ? { ...p, letter: L } : p)));
    else placeTileAt(pk.tile, pk.spot, L);
  };
  const undoLast = () => setPending((prev) => {
    if (!prev.length) return prev;
    const last = prev[prev.length - 1];
    setCursor((cur) => ({ r: last.r, c: last.c, dir: cur?.dir || 'H' }));
    return prev.slice(0, -1);
  });
  const onRackTap = (tile) => {
    if (glance) { setGlance(false); }
    if (!cursor) { fail('Tap a square on the board first.'); return; }
    if (tile.letter === '?') return openBlank(tile);
    placeAt(tile);
  };
  const onCellClick = (r, c) => {
    const k = `${r},${c}`;
    const draft = pendingMap.get(k);
    if (draft) {
      if (draft.blank) { // blank draft: change its letter in place (or recall it from the picker)
        const rc = vp.current?.cellRect(r, c);
        setPicker({ edit: { r, c }, current: draft.letter, anchor: rc ? { x: rc.left + rc.width / 2, y: rc.top, h: rc.height } : null });
        return;
      }
      setPending((prev) => prev.filter((p) => !(p.r === r && p.c === c)));
      setCursor((cur) => ({ r, c, dir: cur?.dir || 'H' }));
      return;
    }
    if (board[r][c]) return;
    if (cursor && cursor.r === r && cursor.c === c) setCursor({ r, c, dir: cursor.dir === 'H' ? 'V' : 'H' });
    else setCursor({ r, c, dir: cursor?.dir || 'H' });
  };
  const recallAll = () => { setPending([]); };

  const sortRack = () => {
    const next = sortMode === 'az' ? 'pts' : 'az';
    const sorted = [...orderedRack].sort((a, b) => (sortMode === 'az'
      ? (a.letter === '?') - (b.letter === '?') || a.letter.localeCompare(b.letter)
      : b.value - a.value || a.letter.localeCompare(b.letter)));
    setOrder(sorted.map((t) => t.id));
    setSortMode(next);
  };
  const shuffleRack = () => {
    const ids = [...order];
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    setOrder(ids);
  };

  const preview = useMemo(() => {
    if (!board || !pending.length) return null;
    return evaluateMove(board, pending);
  }, [board, pending]);

  // Live ✓/✗ for the words being built (Strict mode with live preview on; the server decides).
  const checkKey = preview?.ok ? pending.map((p) => `${p.tileId}@${p.r},${p.c}${p.letter}`).join('|') : '';
  const liveCheck = !!(myTurn && checkKey && state.settings.livePreview && state.settings.mode === 'strict');
  useEffect(() => {
    if (!liveCheck) return undefined;
    let live = true;
    const t = setTimeout(async () => {
      const r = await emit('player:check', { placements: pending.map(({ tileId, r: rr, c, letter }) => ({ tileId, r: rr, c, letter })) });
      if (live && r.ok) setCheck({ key: checkKey, invalid: r.invalid });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [liveCheck, checkKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const checked = liveCheck && check?.key === checkKey ? check : null;

  const submit = async () => {
    if (sending) return;
    if (!pending.length) return fail('Place some tiles first.');
    setSending(true);
    const r = await emit('player:play', { placements: pending.map(({ tileId, r: rr, c, letter }) => ({ tileId, r: rr, c, letter })) });
    setSending(false);
    if (r.error) return fail(r.error);
    setPending([]); setCursor(null); setResetKey((k) => k + 1);
    socket.emit('player:cursor', { hide: true });
    flash(r.pending ? 'Played. Waiting for challenges…' : 'Played', 'good');
  };
  const pass = () => setConfirm({
    title: 'Pass your turn?', message: `You score nothing this turn. ${state.scorelessLimit} scoreless turns in a row end the game.`, label: 'Pass',
    run: async () => { const r = await emit('player:pass'); if (r.error) fail(r.error); else { setPending([]); setCursor(null); } },
  });
  const doSwap = async () => {
    const r = await emit('player:exchange', { tileIds: [...swapSel] });
    if (r.error) return fail(r.error);
    setSwapSel(new Set()); setModal(null); setPending([]); setCursor(null);
    flash('Tiles exchanged.', 'good');
  };

  // ── keyboard play (laptops, tablets with a keyboard) ──
  useEffect(() => {
    if (!joined || superseded || botSeat || state?.phase !== 'playing' || state.paused) return undefined;
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select')) return;
      const letter = /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : null;
      if (picker) {
        if (letter) { e.preventDefault(); chooseBlank(letter); }
        if (e.key === 'Escape') setPicker(null);
        return;
      }
      if (confirm) return;
      if (e.key === 'Escape') { if (modal) setModal(null); else if (inspect) setInspect(null); else recallAll(); return; }
      if (modal || glance) return;
      const spot = cursor || { r: 7, c: 7, dir: 'H' };
      const arrow = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
      if (arrow) {
        const r = Math.min(BOARD_SIZE - 1, Math.max(0, spot.r + (cursor ? arrow[0] : 0))), c = Math.min(BOARD_SIZE - 1, Math.max(0, spot.c + (cursor ? arrow[1] : 0)));
        setCursor({ r, c, dir: spot.dir }); ensureVisible(r, c);
      } else if (e.key === ' ') setCursor({ ...spot, dir: spot.dir === 'H' ? 'V' : 'H' });
      else if (e.key === 'Backspace') undoLast();
      else if (e.key === 'Enter') { if (myTurn) submit(); }
      else if (letter) {
        const free = orderedRack.filter((t) => !usedIds.has(t.id));
        const blank = free.find((t) => t.letter === '?');
        const tile = (e.shiftKey && blank) || free.find((t) => t.letter === letter) || blank;
        const at = nextFree(spot);
        if (!tile) fail(`No ${letter} on your rack.`);
        else if (!at) fail('No room in that direction.');
        else placeTileAt(tile, at, letter);
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ───────────── render ─────────────
  if (!joined) {
    return (
      <div className="h-dvh-lock table-top flex flex-col">
        <div className="p-3 flex justify-end"><StatusPill status={conn} onReconnect={() => socket.connect()} /></div>
        <div className="flex-1 min-h-0 overflow-y-auto">
          <JoinForm initialRoom={roomParam || session?.roomCode} initialName={session?.name} error={joinError} busy={busy || conn !== 'connected'} onJoin={join} />
        </div>
      </div>
    );
  }
  if (!state || !priv) return <div className="h-dvh-lock flex items-center justify-center table-top">Finding your seat…</div>;

  const you = state.players.find((p) => p.id === me);
  const cur = state.players.find((p) => p.id === state.currentPlayerId);
  let remaining = null;
  if (state.phase === 'playing' && !state.paused) {
    const frozen = !!state.hold && !myTurn; // current player offline → their clock is held
    if (state.settings.timer === 'turn' && state.turnDeadline) remaining = state.turnDeadline - (frozen ? state.hold.since : now);
    if (state.settings.timer === 'chess' && you?.clockMs != null) remaining = myTurn ? you.clockMs - (now - state.serverNow) : you.clockMs;
  }
  const timerText = remaining != null ? fmtClock(remaining) : (myTurn || (state.phase === 'playing' && cur)) && state.turnStartedAt ? fmtClock(now - state.turnStartedAt) : null;
  // The bag count stays private when the host hides tile information.
  const bag = ['playing', 'challenge'].includes(state.phase) && state.bagCount != null ? state.bagCount : null;
  const header = (
    <div className="ps-head shrink-0">
      <header className={`flex items-center gap-2 px-3 h-14 shrink-0 ${myTurn ? 'ps-turn' : 'panel'}`}>
        <StatusPill compact status={conn} onReconnect={() => { socket.disconnect(); socket.connect(); }} />
        <div className="min-w-0 flex-1" aria-live="polite">
          <div className="font-semibold text-lg leading-tight truncate">{myTurn ? 'Your turn' : you?.name}</div>
          <div className="text-sm truncate leading-tight">
            {state.phase === 'playing' ? (myTurn ? null : <span className="muted">{cur?.name}'s turn{cur && !cur.connected && !cur.isBot ? ' (offline)' : ''}</span>) : state.phase === 'challenge' ? <span className="muted">Challenge window</span> : <span className="muted">{{ lobby: `Room ${state.roomCode}`, draw: 'Opening draw', ended: 'Game over' }[state.phase]}</span>}
            {bag != null && myTurn && <span className="muted">{bag} tiles in the bag</span>}
          </div>
        </div>
        {timerText && <div className={`tabular-nums ${remaining != null ? 'text-lg font-bold' : 'text-sm muted'} ${remaining != null && remaining < 10000 && !myTurn ? 'bad' : ''}`} title={remaining == null ? 'Time on this turn' : 'Time left'}>{timerText}</div>}
        <div className="score text-3xl" aria-label={`Your score ${you?.score ?? 0}`}>{you?.score ?? 0}</div>
        <button className="btn btn-icon hide-xxs" aria-label="Look up a word" title="Look up any word" onClick={() => setInspect({ words: [], idx: 0, entry: null })}><Icon name="search" /></button>
        <button className="btn btn-icon hide-xs" disabled={!state.history.length} aria-label="Word history" title="Word history" onClick={() => setModal({ type: 'history' })}><Icon name="history" /></button>
        <button className="btn btn-icon" aria-label="Settings" onClick={() => setModal({ type: 'menu' })}><Icon name="settings" /></button>
      </header>
      {conn !== 'connected' && <div className="shrink-0 text-center text-xs py-1 bg-red-800 text-white" role="status">Connection lost. Reconnecting to your seat…</div>}
      {state.hold && !myTurn && <div className="shrink-0 text-center text-xs py-1 panel2" role="status">{cur?.name} lost connection, so their timer is on hold</div>}
    </div>
  );

  // Panels and dialogs that the header can open: available in every phase, not just on the board.
  const lookup = inspect && (
    <WordPanel words={inspect.words} idx={inspect.idx} entry={inspect.entry}
      onIdx={(idx) => setInspect((v) => v && { ...v, idx })} onClose={() => setInspect(null)} />
  );
  const dialogs = (
    <>
      {modal?.type === 'history' && (
        <Modal onClose={() => setModal(null)} title={`Word history (${state.history.length})`}>
          <div className="flex justify-end mb-2">{state.lastMove && state.phase !== 'ended' && <button className="btn px-3 py-1 text-sm" onClick={() => { setModal(null); centerOnLastMove(); }}>Show latest move</button>}</div>
          <div className="max-h-[60vh] overflow-auto scroll-thin">
            <HistoryList history={state.history} latestI={state.lastMove?.i} selectedI={inspect?.entry?.i} onSelect={(h) => { setModal(null); selectEntry(h); }} />
          </div>
        </Modal>
      )}
      {modal?.type === 'menu' && <MenuModal {...{ theme, setTheme, setModal, keepAwake, setKeepAwake, autoGlance, setAutoGlance, turnSound, setTurnSound, session, setConfirm }} />}
      {confirm && <ConfirmDialog title={confirm.title} message={confirm.message} confirmLabel={confirm.label} danger={confirm.danger}
        onCancel={() => setConfirm(null)} onConfirm={() => { const c = confirm; setConfirm(null); c.run(); }} />}
    </>
  );

  if (botSeat) {
    return (
      <div className="h-dvh-lock table-top flex flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="text-5xl accent"><Icon name="bot" /></div>
        <div className="text-xl font-black">A bot is minding your seat</div>
        <div className="muted max-w-xs">The host handed your tiles and score to a bot. Take the seat back whenever you are ready.</div>
        <button className="btn btn-accent px-6 py-3 text-lg" onClick={() => { const s = storage.get(SESSION_KEY); if (s) join(s.roomCode, s.name); }}>Take my seat back</button>
      </div>
    );
  }

  if (superseded) {
    return (
      <div className="h-dvh-lock table-top flex flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="text-5xl accent"><Icon name="phone" /></div>
        <div className="text-xl font-black">Your seat is open on another device</div>
        <div className="muted max-w-xs">This device has been paused so two phones can't play the same seat. Use this device to take the seat back.</div>
        <button className="btn btn-accent px-6 py-3 text-lg" onClick={() => { const s = storage.get(SESSION_KEY); if (s) join(s.roomCode, s.name); }}>Use this device</button>
      </div>
    );
  }

  if (state.phase === 'lobby') {
    return (
      <div className="h-dvh-lock table-top flex flex-col">{header}
        <div className="flex-1 min-h-0 relative flex flex-col items-center justify-center gap-4 p-6 text-center">
          <div className="text-5xl"><TileWord word={state.roomCode} /></div>
          <h1 className="text-3xl font-bold">You're in, {you?.name}</h1>
          <div>The game starts when the host is ready.</div>
          <div className="w-full max-w-xs rule text-lg">{state.players.map((p) => <div key={p.id} className="py-2 text-left flex justify-between">{p.name}{p.isBot && <Icon name="bot" />}</div>)}</div>
          <button className="text-sm muted underline" onClick={() => setConfirm({ title: 'Leave this room?', message: 'Your seat is freed for someone else.', label: 'Leave', danger: true, run: leaveSeat })}>Leave room</button>
          {lookup}
        </div>
        {dialogs}
      </div>
    );
  }

  if (state.phase === 'draw') {
    const d = state.draw;
    const mine = d.results[me];
    const eligible = d.eligible.includes(me);
    return (
      <div className="h-dvh-lock table-top flex flex-col">{header}
        <div className="flex-1 min-h-0 relative flex flex-col items-center justify-center gap-5 p-6 text-center">
          <h1 className="text-2xl font-bold">{d.message || 'Draw a tile to see who goes first'}</h1>
          {eligible && !mine ? (
            <button className="btn btn-accent rounded-3xl text-[6rem] w-44 h-44" aria-label="Draw a tile from the bag" onClick={async () => { vibrate(30); const r = await emit('player:draw'); if (r.error) fail(r.error); }}><Icon name="bag" /></button>
          ) : (
            <div className="rtile w-32" style={{ fontSize: 80, opacity: mine ? 1 : 0.35 }}>{mine && <span className="l">{mine === '?' ? '' : mine}</span>}</div>
          )}
          <div className="muted">{eligible && !mine ? 'Tap the bag' : mine ? (mine === '?' ? 'A blank, which beats everything' : `You drew ${mine}`) : 'Watching the tie-break…'}</div>
          {msg?.kind === 'bad' && <div className="bad text-sm">{msg.text}</div>}
          {lookup}
        </div>
        {dialogs}
      </div>
    );
  }

  if (state.phase === 'ended') {
    return <div className="h-dvh-lock table-top flex flex-col">{header}<div className="flex-1 min-h-0 relative"><div className="h-full overflow-auto"><AwardsModal end={state.end} compact youId={me} /></div>{lookup}</div>{dialogs}</div>;
  }

  const challengeOpen = state.phase === 'challenge' && state.pending;
  const canChallenge = challengeOpen && state.pending.playerId !== me && !state.pending.accepted.includes(me);
  const challengeLeft = challengeOpen ? Math.max(0, Math.ceil((state.pending.endsAt - now) / 1000)) : 0;
  const opponentsHold = state.unseen ? (() => { const u = [...state.unseen]; for (const t of rack) { const i = u.indexOf(t.letter); if (i >= 0) u.splice(i, 1); } return u; })() : null;
  const blurred = hidden;

  return (
    <div className="h-dvh-lock table-top player-shell">
      {header}

      {/* board / glance */}
      <div className="ps-board flex-1 min-h-0 relative">
        {glance ? (
          <div className="h-full flex flex-col justify-center gap-4 p-3">
            <div className="grid grid-cols-2 gap-2">
              {state.players.map((p) => (
                <div key={p.id} className={`p-row justify-between ${p.id === state.currentPlayerId ? 'on' : ''}`}>
                  <span className="truncate font-semibold">{p.name}</span><b className="score text-2xl">{p.score}</b>
                </div>
              ))}
            </div>
            {state.lastMove && <button className="text-center muted" onClick={centerOnLastMove}>Last word: <b style={{ color: 'var(--text)' }}>{state.lastMove.word}</b> for {state.lastMove.score}. Tap to see it.</button>}
            <TileRack tiles={orderedRack} usedIds={usedIds} big blurred={blurred} onTap={onRackTap} onReorder={setOrder} />
            <div className="text-center text-xs muted">Drag tiles to rearrange them while you wait</div>
          </div>
        ) : (
          <div className="h-full p-1.5 flex flex-col">
            <div className="flex-1 min-h-0 relative">
              <InteractiveBoardViewport ref={vp} board={board} pending={pendingMap} cursor={cursor} lastMove={state.lastMove}
                tentativeCells={state.pending?.cells} selectedWordCells={selectedCells} resetKey={resetKey}
                onCellClick={onCellClick} onTileClick={inspectTile} onDraftDrop={onDraftDrop} animate />
              {picker && <BlankPicker picker={picker} onPick={chooseBlank} onClose={() => setPicker(null)}
                onRecall={picker.edit ? () => { const e = picker.edit; setPicker(null); setPending((prev) => prev.filter((p) => !(p.r === e.r && p.c === e.c))); } : null} />}
            </div>
          </div>
        )}

        {lookup}

        {challengeOpen && (
          <div className="absolute inset-x-2 top-2 panel rounded-xl p-4 shadow-2xl pop z-10">
            <div className="text-sm muted">{state.players.find((p) => p.id === state.pending.playerId)?.name} played</div>
            <div className="text-xl font-black">{state.pending.words.map((w) => w.word).join(' · ')} <span className="accent">{state.pending.score}</span></div>
            {canChallenge ? (
              <div className="grid grid-cols-2 gap-2 mt-2">
                <button className="btn btn-danger py-3 text-lg" onClick={async () => { const r = await emit('player:challenge'); if (r.error) fail(r.error); }}>Challenge ({challengeLeft})</button>
                <button className="btn py-3" onClick={() => emit('player:accept')}>Accept</button>
              </div>
            ) : <div className="text-sm muted mt-1">{state.pending.playerId === me ? 'Waiting to see if anyone challenges' : 'You accepted this play'}: {challengeLeft}s</div>}
          </div>
        )}
        {state.paused && <div className="absolute inset-0 bg-black/60 flex items-center justify-center text-3xl font-bold display gap-3"><Icon name="pause" /> Paused</div>}
      </div>

      {/* status line */}
      <div className="ps-status min-h-7 px-3 flex items-center justify-center text-sm shrink-0">
        {msg ? <span className={msg.kind === 'bad' ? 'bad' : msg.kind === 'good' ? 'good' : ''}>{msg.text}</span>
          : opponentsHold ? <span className="muted truncate">Opponents hold: <b className="font-mono ">{opponentsHold.map((l) => (l === '?' ? '_' : l)).join(' ')}</b></span>
          : state.settings.livePreview && preview ? (preview.ok ? <button onClick={() => setModal({ type: 'score' })} aria-label="Show score breakdown">{preview.words.map((w, i) => <React.Fragment key={i}>{i > 0 && ', '}<span className={checked ? (checked.invalid.includes(w.word) ? 'bad' : 'good') : ''}>{w.word}{checked && (checked.invalid.includes(w.word) ? ' ✗' : ' ✓')}</span></React.Fragment>)} → <b className="accent">{preview.score}</b>{preview.bingo && ' with the 50-point bonus'} <span className="muted text-xs underline">details</span></button> : <span className="muted">{preview.error}</span>)
          : you?.skipNext ? <span className="bad">You lose your next turn (failed challenge)</span> : null}
      </div>

      {/* rack */}
      {!glance && (
        <div className={`ps-rack shrink-0 pb-1 ${shake ? 'shake' : ''}`}>
          {blurred && <button className="rack-cover btn" onClick={() => setHidden(false)}><Icon name="show" /> Show my tiles</button>}
          <TileRack tiles={orderedRack} usedIds={usedIds} blurred={blurred} onTap={onRackTap} onReorder={setOrder} onDropOutside={onRackDrop} onDragMove={onRackDragMove} />
        </div>
      )}

      {/* actions: one row */}
      <div className="ps-actions shrink-0 flex gap-1.5 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-sm">
        <button className="btn" onClick={shuffleRack} aria-label="Shuffle rack"><Icon name="shuffle" /><span className="hide-xs"> Shuffle</span></button>
        <button className="btn" disabled={!pending.length} onClick={undoLast} aria-label="Undo last tile"><Icon name="undo" /><span className="hide-xs"> Undo</span></button>
        <button className="btn" disabled={!pending.length} onClick={recallAll} aria-label="Recall all tiles"><Icon name="recall" /><span className="hide-xs"> Recall</span></button>
        <button className="btn" onClick={() => setModal({ type: 'more' })} aria-label="More actions"><Icon name="more" /> More</button>
        <button className="btn btn-accent flex-1 text-lg" disabled={!myTurn || !pending.length || sending} onClick={submit}>
          {sending ? 'Playing…' : 'Play'}{!sending && state.settings.livePreview && preview?.ok && pending.length ? ` for ${preview.score}` : ''}
        </button>
      </div>
      {dialogs}
      {modal?.type === 'score' && preview?.ok && (
        <Modal onClose={() => setModal(null)} title="Score breakdown">
          <ScoreBreakdown words={preview.words} bingoBonus={preview.bingo ? 50 : 0} total={preview.score} />
        </Modal>
      )}
      {modal?.type === 'more' && (
        <Modal onClose={() => setModal(null)} title="More">
          <div className="grid grid-cols-2 gap-2">
            <button className="btn" onClick={() => { setModal(null); sortRack(); }}><Icon name="sort" />Sort {sortMode === 'az' ? 'A to Z' : 'by value'}</button>
            {hidden ? <button className="btn" onClick={() => { setHidden(false); setModal(null); }}><Icon name="show" />Show tiles</button>
              : <button className="btn" onClick={() => { setHidden(true); setModal(null); }}><Icon name="hide" />Hide tiles</button>}
            <button className="btn" disabled={!myTurn || !state.canExchange} onClick={() => { setSwapSel(new Set()); setModal({ type: 'swap' }); }}><Icon name="swap" />Exchange</button>
            <button className="btn" disabled={!myTurn} onClick={() => { setModal(null); pass(); }}><Icon name="skip" />Pass</button>
            <button className="btn" onClick={() => { setGlance(!glance); setModal(null); }}>{glance ? <><Icon name="board" />Show board</> : <><Icon name="hand" />Big rack</>}</button>
            <button className="btn" onClick={() => setModal({ type: 'history' })}><Icon name="history" />History</button>
            <button className="btn" disabled={state.settings.tileInfo === 'hidden'} onClick={() => setModal({ type: 'tiles' })}><Icon name="bag" />Tiles left{state.bagCount != null && ` (${state.bagCount})`}</button>
            <button className="btn" onClick={() => { setModal(null); setInspect({ words: [], idx: 0, entry: null }); }}><Icon name="search" />Look up a word</button>
          </div>
        </Modal>
      )}
      {modal?.type === 'tiles' && <Modal onClose={() => setModal(null)} title="Tiles not yet played"><TileTracker state={state} rack={rack} /></Modal>}
      {modal?.type === 'swap' && (
        <Modal onClose={() => setModal(null)} title="Exchange tiles (uses your turn)">
          <TileRack tiles={orderedRack} big selected={swapSel} onSelect={(t) => setSwapSel((s) => { const n = new Set(s); n.has(t.id) ? n.delete(t.id) : n.add(t.id); return n; })} />
          <div className="flex gap-2 mt-4">
            <button className="btn flex-1" onClick={() => setSwapSel(new Set(rack.map((t) => t.id)))}>Select all</button>
            <button className="btn btn-accent flex-1" disabled={!swapSel.size} onClick={() => setConfirm({ title: 'Exchange tiles?', message: `Swap ${swapSel.size} tile(s) and end your turn.`, label: 'Exchange', run: doSwap })}>Exchange {swapSel.size || ''}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Forget the saved seat and tell the server, so the lobby does not keep a ghost player. */
async function leaveSeat() {
  await emit('player:leave');
  storage.del(SESSION_KEY); storage.del(PENDING_KEY);
  window.location.href = '/join';
}

function Modal({ title, children, onClose }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="panel w-full sm:max-w-md max-h-full overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1rem,env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-3"><h3 className="font-bold text-xl">{title}</h3><button className="btn btn-icon" aria-label="Close" onClick={onClose}><Icon name="x" /></button></div>
        {children}
      </div>
    </div>
  );
}

function MenuModal({ theme, setTheme, setModal, keepAwake, setKeepAwake, autoGlance, setAutoGlance, turnSound, setTurnSound, session, setConfirm }) {
  const secure = window.isSecureContext && 'wakeLock' in navigator;
  return (
    <Modal title="Settings" onClose={() => setModal(null)}>
      <label className="flex justify-between items-center py-2">
        <span>Keep screen awake<span className="block text-xs muted">{secure ? 'While this page is open' : 'Plays a silent video, because this page is not on HTTPS'}</span></span>
        <input type="checkbox" className="w-6 h-6 accent-amber-400" checked={keepAwake} onChange={(e) => { setKeepAwake(e.target.checked); storage.set('scrabble.keepAwake', e.target.checked); }} />
      </label>
      <label className="flex justify-between items-center py-2">
        <span>Big rack when it's not my turn</span>
        <input type="checkbox" className="w-6 h-6 accent-amber-400" checked={autoGlance} onChange={(e) => { setAutoGlance(e.target.checked); storage.set('scrabble.autoGlance', e.target.checked); }} />
      </label>
      <label className="flex justify-between items-center py-2">
        <span>Chime when it's my turn</span>
        <input type="checkbox" className="w-6 h-6 accent-amber-400" checked={turnSound} onChange={(e) => { setTurnSound(e.target.checked); storage.set('scrabble.turnSound', e.target.checked); if (e.target.checked) { AudioEngine.unlock(); AudioEngine.chime(); } }} />
      </label>
      <div className="py-2"><div className="mb-1">Theme</div>
        <div className="flex gap-1.5 flex-wrap">{THEMES.map(([id, l]) => <button key={id} className={`btn text-xs py-1 ${theme === id ? 'btn-accent' : ''}`} onClick={() => setTheme(id)}>{l}</button>)}</div></div>
      <div className="text-sm muted mt-2">You're in room {session?.roomCode}. Your seat is saved on this phone, so refreshing or locking the screen won't lose it.</div>
      <button className="btn w-full mt-4 bad" onClick={() => { setModal(null); setConfirm?.({ title: 'Forget this seat?', message: 'You will need to rejoin with your name, and the host may need to hand your old seat to a bot.', label: 'Forget seat', danger: true, run: leaveSeat }); }}>Forget this seat</button>
    </Modal>
  );
}


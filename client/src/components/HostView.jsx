import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { socket, emit, useConnection, syncClock, useNow, storage, fmtClock } from '../socket.js';
import InteractiveBoardViewport from './InteractiveBoardViewport.jsx';
import { useKeepAwake } from '../keepAwake.js';
import { THEMES, getTheme, applyTheme } from '../theme.js';
import { setLookupRoom } from '../lookupClient.js';
import TileTracker from './TileTracker.jsx';
import HouseManager from './HouseManager.jsx';
import { wordsAt } from '@shared/boardWords.js';
import WordPanel from './WordPanel.jsx';
import HistoryList from './HistoryList.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import AudioEngine from './AudioEngine.js';
import AwardsModal from './AwardsModal.jsx';
import Icon from '../icons.jsx';
import TileWord from './TileWord.jsx';
import { TILE_STEP_MS } from '../camera.js';
import { HostLobby, QR, buildUrls, useLanIp } from './Lobby.jsx';

const Board3D = lazy(() => import('./Board3D.jsx')); // three.js loads only when 3D is switched on
const HOST_KEY = 'scrabble.host';

export default function HostView({ spectator = false }) {
  const conn = useConnection();
  const lan = useLanIp();
  const [state, setState] = useState(null);
  const [aim, setAim] = useState(null);
  const [error, setError] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [theme, setTheme] = useState(getTheme);
  const vp = useRef(null);
  const drafting = useRef(false); const homeTimer = useRef(0); const seenMove = useRef(null);
  const [view3d, setView3d] = useState(() => storage.get('scrabble.view3d') ?? false);
  useEffect(() => { storage.set('scrabble.view3d', view3d); }, [view3d]);
  const [focusLast, setFocusLast] = useState(() => storage.get('scrabble.actionCam') ?? true);
  const [rejected, setRejected] = useState(null); // { id, player, words:[] } from Strict Mode
  const [tracker, setTracker] = useState(false);
  const [tab, setTab] = useState('history');
  const [pts, setPts] = useState(null);
  useEffect(() => { if (!pts) return undefined; const t = setTimeout(() => setPts(null), 2300); return () => clearTimeout(t); }, [pts]);
  const [seats, setSeats] = useState([]);
  useEffect(() => { if (spectator) return undefined; const on = (x) => setSeats(x); socket.on('host:seats', on); return () => socket.off('host:seats', on); }, [spectator]);
  const [audioReady, setAudioReady] = useState(false);
  const [vol, setVol] = useState(AudioEngine.volume);
  const [muted, setMuted] = useState(AudioEngine.muted);
  const [showAwards, setShowAwards] = useState(true);
  const [banner, setBanner] = useState(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const [inspect, setInspect] = useState(null); // { words:[{dir,word,cells}], idx, entry? } — empty words = search mode
  const now = useNow(250);
  const lastTick = useRef(0);
  useKeepAwake(true); // a shared board that goes to sleep mid-game is useless

  useEffect(() => { applyTheme(theme); }, [theme]);
  useEffect(() => { if (state?.roomCode) setLookupRoom(state); }, [state]);
  useEffect(() => { storage.set('scrabble.actionCam', focusLast); }, [focusLast]);
  // ── action camera: follow face-down tiles while a player builds, then every tile as the word lands ──
  const liveAim = aim && state?.phase === 'playing' && aim.playerId === state.currentPlayerId ? aim : null;
  const draftKey = JSON.stringify(liveAim?.cells || []);
  useEffect(() => {
    if (!focusLast) return undefined;
    if (liveAim?.cells?.length) { drafting.current = true; vp.current?.followDraft(liveAim.cells); return undefined; }
    if (!drafting.current) return undefined;
    drafting.current = false;
    const t = setTimeout(() => vp.current?.reset(), 500); // tiles recalled; a real play cancels this below
    homeTimer.current = t;
    return undefined;
  }, [draftKey, focusLast]); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = state?.pending?.cells || state?.lastMove?.cells;
  const freshKey = state && fresh ? fresh.map(({ r, c }) => `${r},${c},${state.board[r][c]?.n}`).join('|') : '';
  useEffect(() => {
    if (!state) return;
    const first = seenMove.current === null;
    const again = seenMove.current === freshKey;
    seenMove.current = freshKey;
    if (first || again || !freshKey || !focusLast) return;
    clearTimeout(homeTimer.current); drafting.current = false;
    // the whole main word, read off the board (a challenge-mode play has no lastMove yet)
    const dir = fresh.length > 1 ? (fresh[0].r === fresh[1].r ? 'H' : 'V') : null;
    const runs = wordsAt(state.board, fresh[0].r, fresh[0].c);
    vp.current?.playMove(fresh, (runs.find((w) => w.dir === dir) || runs[0]).cells);
  }, [freshKey, !!state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (spectator) return undefined;
    const on = (r) => setRejected(r);
    socket.on('host:rejected', on);
    return () => socket.off('host:rejected', on);
  }, [spectator]);

  // create / resume / spectate
  useEffect(() => {
    const roomParam = new URLSearchParams(window.location.search).get('room');
    let retry = 0;
    const connect = async () => {
      clearTimeout(retry);
      if (spectator) {
        const r = await emit('spectate', { roomCode: roomParam });
        if (r.error) setError(r.error); else setError('');
        return;
      }
      const saved = storage.get(HOST_KEY);
      if (saved) {
        const r = await emit('host:resume', saved);
        if (!r.error) return;
        // Only replace the room when the server says it is gone. A slow or dropped reply must never abandon a live game.
        if (r.error !== 'Room not found') { retry = setTimeout(() => socket.connected && connect(), 2000); return; }
      }
      const r = await emit('host:create', {});
      if (r.roomCode) storage.set(HOST_KEY, r);
      else retry = setTimeout(() => socket.connected && connect(), 2000);
    };
    socket.on('connect', connect);
    if (socket.connected) connect();
    const onState = (s) => { syncClock(s.serverNow); setState(s); };
    const onCursor = (c) => setAim(c);
    const onEnd = () => setError('The host has turned off board mirrors for this room.');
    socket.on('spectateEnd', onEnd);
    socket.on('state', onState);
    socket.on('cursor', onCursor);
    return () => { clearTimeout(retry); socket.off('spectateEnd', onEnd); socket.off('connect', connect); socket.off('state', onState); socket.off('cursor', onCursor); };
  }, [spectator]);

  // sound effects + banners
  useEffect(() => {
    const onFx = (e) => {
      const name = (id) => state?.players.find((p) => p.id === id)?.name || '';
      switch (e.type) {
        case 'place': {
          const n = Math.min(7, e.count || 1), confirmed = !e.tentative && state?.phase === 'challenge'; // those tiles already landed
          if (!confirmed) AudioEngine.clacks(n);
          if (!e.tentative) setTimeout(() => setPts({ id: Date.now(), v: e.score }), confirmed ? 0 : n * TILE_STEP_MS + 200);
          break;
        }
        case 'bag': AudioEngine.bag(); break;
        case 'bingo': AudioEngine.fanfare(); setBanner({ text: `${name(e.playerId)} played all seven tiles: +50`, kind: 'bingo' }); break;
        case 'challengeOpen': AudioEngine.chime(); break;
        case 'challengeResult':
          if (e.success) { AudioEngine.gavel(); setBanner({ text: `Challenge upheld: ${e.invalid.join(', ')} is not valid`, kind: 'bad' }); }
          else { AudioEngine.buzzer(); setBanner({ text: 'Challenge failed: the play stands', kind: 'good' }); }
          break;
        case 'timeout': AudioEngine.buzzer(); break;
        case 'undo': AudioEngine.clack(0, 0.6); setBanner({ text: 'The last turn was undone', kind: 'info' }); break;
        case 'gameOver': AudioEngine.fanfare(); setShowAwards(true); break;
        case 'turn': setAim(null); break;
        default:
      }
    };
    socket.on('fx', onFx);
    return () => socket.off('fx', onFx);
  }, [state]);
  useEffect(() => { if (!banner) return; const t = setTimeout(() => setBanner(null), 3200); return () => clearTimeout(t); }, [banner]);

  const enableAudio = () => { AudioEngine.unlock(); setAudioReady(true); };
  // Android app / kiosk browsers allow sound without a tap — try once on load.
  useEffect(() => {
    try { AudioEngine.unlock(); } catch { /* blocked until a gesture */ }
    const t = setTimeout(() => { if (AudioEngine.ready) setAudioReady(true); }, 400);
    return () => clearTimeout(t);
  }, []);

  // low-time ticks
  const cur = state?.players.find((p) => p.id === state.currentPlayerId);
  let remaining = null;
  if (state && state.phase === 'playing' && !state.paused) {
    const frozen = !!state.hold; // current player is offline: their clock is held for the reconnect grace period
    if (state.settings.timer === 'turn' && state.turnDeadline) remaining = state.turnDeadline - (frozen ? state.hold.since : now);
    if (state.settings.timer === 'chess' && cur) remaining = cur.clockMs - (frozen ? 0 : now - state.serverNow);
  }
  useEffect(() => {
    if (remaining == null || remaining > 10000 || remaining < -1000) return;
    const sec = Math.ceil(remaining / 1000);
    if (sec !== lastTick.current) { lastTick.current = sec; AudioEngine.tick(sec <= 5); }
  }, [remaining]);

  const selectedCells = useMemo(() => inspect?.words[inspect.idx]?.cells || null, [inspect]);

  if (error) return <div className="h-dvh-lock table-top flex flex-col gap-5 items-center justify-center text-xl p-6 text-center">{error}<a className="btn" href="/">Back to start</a></div>;
  if (!state) return <div className="h-dvh-lock table-top flex items-center justify-center">{conn === 'connected' ? 'Setting up the room…' : 'Connecting…'}</div>;

  const urls = buildUrls(lan.ip, state.roomCode);
  if (state.phase === 'lobby') {
    if (spectator) return <div className="h-dvh-lock table-top flex flex-col items-center justify-center gap-5"><div className="text-7xl"><TileWord word={state.roomCode} /></div><div className="text-lg">Waiting for the host to start. {state.players.length} of {state.maxPlayers} seats taken.</div></div>;
    return <div className="h-dvh-lock table-top"><HostLobby state={state} lan={lan} onEnableAudio={enableAudio} audioReady={audioReady} /></div>;
  }

  const pendingCells = state.pending?.cells;
  const inspectTile = (r, c) => {
    const words = wordsAt(state.board, r, c);
    if (words.length) { setInspect({ words, idx: 0, entry: null }); setTab('lookup'); }
  };
  const selectEntry = (h) => {
    const words = (h.words || []).filter((w) => w.cells?.length).map((w) => ({ dir: w.dir || 'H', word: w.word, cells: w.cells.map(([r, c]) => ({ r, c })), isMain: w.isMain }));
    if (!words.length) return;
    setInspect({ words, idx: Math.max(0, words.findIndex((w) => w.isMain)), entry: h }); setTab('lookup');
  };
  const showLatest = () => {
    const h = state.history.findLast?.((x) => x.type === 'play') ?? [...state.history].reverse().find((x) => x.type === 'play');
    if (h) selectEntry(h);
  };
  const challengeLeft = state.pending ? Math.max(0, Math.ceil((state.pending.endsAt - now) / 1000)) : 0;

  const dead = !audioReady ? enableAudio : undefined;
  const boardProps = {
    board: state.board, lastMove: state.lastMove, tentativeCells: pendingCells, aim: liveAim, onTileClick: inspectTile, selectedWordCells: selectedCells,
  };
  return (
    <div className="h-dvh-lock host-shell table-top relative" onClick={dead}>
      <main className="relative min-w-0 min-h-0 overflow-hidden">
        {view3d ? (
          <Suspense fallback={<div className="absolute inset-0 grid place-items-center muted">Setting up the table…</div>}>
            <Board3D ref={vp} {...boardProps} theme={theme} onUnavailable={() => { setView3d(false); setBanner({ text: 'This device cannot show the 3D board', kind: 'info' }); }} />
          </Suspense>
        ) : <div className="absolute inset-[1.5vmin]"><InteractiveBoardViewport ref={vp} {...boardProps} longLabels /></div>}
        {pts && pts.v > 0 && <div key={pts.id} className="float-pts score" aria-hidden="true">+{pts.v}</div>}
        {banner && (
          <div role="status" className={`absolute left-1/2 top-[6%] -translate-x-1/2 z-10 w-max max-w-[92%] text-center px-7 py-3 rounded-xl text-2xl xl:text-3xl font-bold display shadow-2xl ${banner.kind === 'bingo' ? 'btn-accent' : 'panel'}`}>
            {banner.text}
          </div>
        )}
        {state.phase === 'draw' && <DrawOverlay state={state} />}
        {state.phase === 'challenge' && state.pending && (
          <div className="absolute bottom-[4%] left-1/2 -translate-x-1/2 z-10 w-max max-w-[92%] panel rounded-xl px-6 py-3 text-center shadow-2xl">
            <div className="text-2xl font-bold display">{state.pending.words.map((w) => w.word).join(', ')} <span className="accent score">{challengeLeft}s</span></div>
            <div className="muted">Think it's not a word? Tap Challenge on your phone.</div>
          </div>
        )}
        {state.paused && <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 text-5xl font-bold display gap-4"><Icon name="pause" /> Paused</div>}
      </main>

      <aside className="panel host-side scroll-thin">
        <div className="flex items-center gap-3">
          <QR data={urls.join} size={64} />
          <div className="min-w-0 flex-1">
            <div className="muted text-sm flex items-center gap-2">Join with code <ConnDot status={conn} /></div>
            <div className="text-3xl mt-1"><TileWord word={state.roomCode} /></div>
          </div>
        </div>

        <div className={`host-players rule ${state.players.length > 4 ? 'many' : ''}`}>
          {state.players.map((p) => {
            const active = p.id === state.currentPlayerId;
            const held = active && state.hold;
            let clock = null;
            if (state.settings.timer === 'chess' && p.clockMs != null) clock = active && state.phase === 'playing' && !state.paused && !state.hold ? p.clockMs - (now - state.serverNow) : p.clockMs;
            const time = clock ?? (active ? remaining : null);
            const low = time != null && time < (state.settings.timer === 'chess' ? 60000 : 10000);
            const lastBy = state.lastMove?.playerId === p.id ? state.lastMove : null;
            const away = !p.connected && !p.isBot;
            return (
              <div key={p.id} className={`p-row ${active ? 'on' : ''}`} aria-current={active ? 'true' : undefined} data-player-card>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-lg leading-tight flex items-center gap-1.5"><span className="truncate">{p.name}</span>{p.isBot && <Icon name="bot" />}{away && <Icon name="offline" />}</div>
                  <div className="text-sm muted flex items-center gap-2 leading-tight mt-0.5">
                    <span className="card-pips" aria-label={`${p.rackCount} tiles`}>{Array.from({ length: p.rackCount }, (_, k) => <i key={k} />)}</span>
                    {time != null ? <span className={`tabular-nums ${low ? 'font-bold' : ''} ${low && !active ? 'bad' : ''}`}>{fmtClock(time)}</span>
                      : active && state.phase === 'playing' && !state.paused && <span className="tabular-nums">{fmtClock(Math.max(0, now - (state.turnStartedAt || now)))}</span>}
                    {held ? <span>offline, timer held</span> : away ? <span>offline</span> : p.skipNext ? <span>loses next turn</span> : null}
                  </div>
                </div>
                {lastBy && <span className="p-delta font-semibold tabular-nums" key={lastBy.n}>+{lastBy.score}</span>}
                <div className="score text-3xl">{p.score}</div>
              </div>
            );
          })}
        </div>

        {state.lastMove && !(tab === 'lookup' && inspect) && (
          <button className="btn justify-between w-full" onClick={showLatest} title="Show the last move on the board" aria-label={`Show last move, ${state.lastMove.word}, ${state.lastMove.score} points`}>
            <span className="truncate text-lg">{state.lastMove.word}</span><span className="score accent text-xl">+{state.lastMove.score}</span>
          </button>
        )}
        {state.unseen && <div className="text-sm"><span className="muted">Still on racks </span><b className="tracking-widest">{state.unseen.map((l) => (l === '?' ? '_' : l)).join('')}</b></div>}

        {tab === 'lookup' && inspect ? (
          <WordPanel className="inline" words={inspect.words} idx={inspect.idx} entry={inspect.entry}
            onIdx={(idx) => setInspect((v) => v && { ...v, idx })} onClose={() => { setInspect(null); setTab('history'); }} />
        ) : (
          <div className="flex-1 min-h-[6rem] overflow-y-auto scroll-thin">
            <HistoryList history={state.history} onSelect={selectEntry} selectedI={inspect?.entry?.i} latestI={state.lastMove?.i} />
          </div>
        )}

        <div className="flex items-center gap-1.5 board-tools" role="toolbar" aria-label="Board tools">
          <button className="btn h-10 tabular-nums" disabled={state.settings.tileInfo === 'hidden'} onClick={() => setTracker(true)} aria-label={`Tile tracker, ${state.bagCount ?? 'hidden'} tiles in the bag`} title="Tiles left in the bag"><Icon name="bag" />{state.bagCount ?? '–'}</button>
          <button className="btn h-10" aria-pressed={view3d} onClick={() => setView3d((v) => !v)} title="Switch between flat and 3D board"><Icon name="cube" />3D</button>
          <button className="btn btn-icon" aria-pressed={focusLast} onClick={() => { if (focusLast) vp.current?.reset(); setFocusLast((v) => !v); }} title={`Action camera is ${focusLast ? 'on' : 'off'}: it follows every tile`} aria-label="Action camera"><Icon name="camera" /></button>
          <span className="flex-1" />
          <button className="btn btn-icon" title="Look up a word" aria-label="Look up a word" onClick={() => { setInspect({ words: [], idx: 0, entry: null }); setTab('lookup'); }}><Icon name="search" /></button>
          {spectator ? <FullscreenButton className="btn btn-icon" /> : <button className="btn btn-icon" title="Host controls" aria-label="Host controls" onClick={() => setDrawer(true)}><Icon name="menu" /></button>}
        </div>
      </aside>

      {rejected && !spectator && <RejectedToast r={rejected} onClose={() => setRejected(null)} />}
      {tracker && (
        <div className="absolute inset-0 z-40 bg-black/60 flex items-center justify-center" onClick={() => setTracker(false)}>
          <div className="panel rounded-2xl p-5 w-[min(520px,92vw)]" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between mb-2"><h3 className="font-bold text-xl">Tiles not yet played</h3><button className="btn btn-icon" aria-label="Close" onClick={() => setTracker(false)}><Icon name="x" /></button></div>
            <TileTracker state={state} rack={[]} />
          </div>
        </div>
      )}
      {!audioReady && <div className="absolute bottom-3 left-3 text-sm panel rounded-lg px-3 py-1.5 pointer-events-none">Click anywhere to turn on sound</div>}

      {drawer && !spectator && (
        <HostDrawer seats={seats} state={state} onClose={() => setDrawer(false)} theme={theme} setTheme={setTheme} focusLast={focusLast} setFocusLast={setFocusLast}
          vol={vol} setVol={(v) => { setVol(v); AudioEngine.setVolume(v); }} muted={muted} setMuted={(m) => { setMuted(m); AudioEngine.setMuted(m); }}
          mirrorUrl={urls.mirror} />
      )}

      {state.phase === 'ended' && showAwards && (
        <AwardsModal end={state.end} onClose={() => setShowAwards(false)} onNewGame={spectator ? null : () => setConfirmNew(true)}
          onRematch={spectator || state.players.length < 2 ? null : () => { setInspect(null); setTab('history'); emit('host:rematch'); }}
          onSelectMove={(m) => {
            const full = state.history.find((h) => h.i === m.i);
            if (full) selectEntry(full);
            else setInspect({ words: [{ dir: m.cells[1] && m.cells[1][0] !== m.cells[0][0] ? 'V' : 'H', word: m.word, cells: m.cells.map(([r, c]) => ({ r, c })) }], idx: 0, entry: null });
            setShowAwards(false);
          }} />
      )}
      {confirmNew && <ConfirmDialog title="Start a new game" message="Return to the lobby for a new game? Scores and history of this match are cleared." confirmLabel="New game" onCancel={() => setConfirmNew(false)} onConfirm={() => { setConfirmNew(false); emit('host:newGame'); }} />}
      {state.phase === 'ended' && !showAwards && (
        <button className="absolute top-3 left-3 z-10 btn btn-accent" onClick={() => setShowAwards(true)}><Icon name="trophy" />Results</button>
      )}
    </div>
  );
}

export function FullscreenButton({ className = 'btn', label = '' }) {
  if (!document.fullscreenEnabled) return null;
  const toggle = (e) => {
    e.stopPropagation();
    (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  };
  return <button className={className} onClick={toggle} title="Full screen" aria-label="Toggle full screen"><Icon name="full" />{label}</button>;
}

function ConnDot({ status }) {
  const map = { connected: ['bg-emerald-400', 'Live'], connecting: ['bg-amber-400 animate-pulse', 'Reconnecting…'], offline: ['bg-rose-500 animate-pulse', 'Offline'] };
  const [cls, label] = map[status] || map.offline;
  if (status === 'connected') return null;
  return <span className="inline-flex items-center gap-1" role="status"><span className={`w-2 h-2 rounded-full ${cls}`} />{label}</span>;
}

function DrawOverlay({ state }) {
  const d = state.draw;
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/55 p-4">
      <div className="panel rounded-2xl px-8 py-7 text-center max-w-2xl">
        <h2 className="text-4xl font-bold">Who goes first?</h2>
        <p className="mt-2 mb-6 text-lg">{d.message || 'Tap the bag on your phone. The letter closest to A starts, and a blank beats an A.'}</p>
        <div className="flex gap-6 justify-center flex-wrap">
          {d.eligible.map((id) => {
            const p = state.players.find((x) => x.id === id);
            const l = d.results[id];
            return (
              <div key={id} className="flex flex-col items-center gap-2 w-28">
                <div className="rtile w-20" style={{ fontSize: 50, opacity: l ? 1 : 0.35 }}>{l && <span className="l">{l === '?' ? '' : l}</span>}</div>
                <div className="font-semibold truncate max-w-full">{p?.name}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function HostDrawer({ seats, state, onClose, theme, setTheme, focusLast, setFocusLast, vol, setVol, muted, setMuted, mirrorUrl }) {
  const [msg, setMsg] = useState('');
  const [confirm, setConfirm] = useState(null); // { title, message, label, run }
  const run = async (ev, payload) => { const r = await emit(ev, payload); setMsg(r.error || ''); if (!r.error && ['host:forceEnd', 'host:newGame'].includes(ev)) onClose(); };
  // Destructive actions always go through an in-app confirmation dialog.
  const act = (ev, payload, confirmText, opts = {}) => {
    if (!confirmText) return run(ev, payload);
    setConfirm({ message: confirmText, title: opts.title, label: opts.label, run: () => run(ev, payload) });
  };
  const offline = state.players.filter((p) => !p.connected && !p.isBot);
  return (
    <div className="absolute inset-0 z-40 flex justify-end bg-black/40" onClick={onClose}>
      <div className="panel w-[min(420px,90vw)] h-full p-5 overflow-auto scroll-thin space-y-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center"><h2 className="text-2xl font-black">Host controls</h2><button className="btn btn-icon" aria-label="Close" onClick={onClose}><Icon name="x" /></button></div>
        <div className="grid grid-cols-2 gap-2">
          <button className="btn" disabled={!['playing', 'challenge'].includes(state.phase)} onClick={() => act('host:pause', { paused: !state.paused })}>{state.paused ? <><Icon name="play" />Resume</> : <><Icon name="pause" />Pause</>}</button>
          <button className="btn" disabled={!state.canUndo} onClick={() => act('host:undo', {}, 'Undo the last turn? The board, scores and racks go back to the last player\'s turn (bot turns since then are undone too).', { title: 'Undo last turn', label: 'Undo' })}><Icon name="undo" />Undo last turn</button>
          <button className="btn" disabled={state.phase !== 'playing' || state.paused} onClick={() => act('host:skip', {}, `Skip ${state.players.find((p) => p.id === state.currentPlayerId)?.name || 'the current player'}'s turn? It is recorded as a scoreless turn.`, { title: 'Skip turn', label: 'Skip turn' })}><Icon name="skip" />Skip turn</button>
          <button className="btn btn-danger" disabled={!['playing', 'challenge'].includes(state.phase)} onClick={() => act('host:forceEnd', {}, 'End the game now? Scores are finalised with the current racks.', { title: 'End game now', label: 'End game' })}><Icon name="stop" />End game</button>
          <button className="btn btn-danger col-span-2" onClick={() => act('host:newGame', {}, 'Abandon this game and return to the lobby? Scores and history are cleared.', { title: 'Back to lobby', label: 'Abandon game' })}><Icon name="again" />Back to lobby</button>
          <FullscreenButton className="btn col-span-2" label=" Full screen" />
        </div>
        <div>
          <h3 className="font-bold mb-2">Players</h3>
          {state.players.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2 py-1">
              <span className="truncate flex items-center gap-1.5">{p.isBot ? <Icon name="bot" /> : !p.connected && <Icon name="offline" className="bad" />}{p.name}</span>
              <span className="flex gap-1 shrink-0">
                {!p.isBot && <button className="btn text-xs" onClick={() => act('host:takeOver', { playerId: p.id, level: 'medium' }, `Replace ${p.name} with a bot? The bot plays their rack and score until they come back.`, { title: 'Take over seat', label: 'Replace with bot' })}>Bot takes over</button>}
                <button className="btn text-xs btn-danger" onClick={() => act('host:kick', { playerId: p.id }, `Kick ${p.name}? Their tiles go back in the bag and they cannot rejoin this seat.`, { title: 'Kick player', label: 'Kick', danger: true })}>Kick</button>
              </span>
            </div>
          ))}
          {offline.length > 0 && <div className="text-xs muted mt-1">Disconnected players rejoin by opening the link on the same phone. If a bot is minding the seat, they get it back.</div>}
        </div>
        <Seats seats={seats} />
        <HouseManager enabled={state.settings.houseWords} />
        <div>
          <h3 className="font-bold mb-2">Audio</h3>
          <div className="flex items-center gap-3">
            <button className="btn btn-icon" aria-label={muted ? 'Unmute' : 'Mute'} onClick={() => setMuted(!muted)}>{muted ? <Icon name="mute" /> : <Icon name="sound" />}</button>
            <input type="range" min="0" max="1" step="0.05" value={vol} onChange={(e) => setVol(+e.target.value)} className="flex-1 accent-amber-400" aria-label="Volume" />
          </div>
        </div>
        <div>
          <h3 className="font-bold mb-2">Theme</h3>
          <div className="flex gap-2 flex-wrap">
            {THEMES.map(([id, label]) => <button key={id} className={`btn ${theme === id ? 'btn-accent' : ''}`} onClick={() => setTheme(id)}>{label}</button>)}
          </div>
          <label className="flex items-center justify-between py-2">Action camera follows every tile <input type="checkbox" className="w-5 h-5 accent-amber-400" checked={focusLast} onChange={(e) => setFocusLast(e.target.checked)} /></label>
        </div>
        <div>
          <h3 className="font-bold mb-2">Board mirror / spectators</h3>
          <label className="flex items-center justify-between py-1">Allow mirrors <input type="checkbox" className="w-5 h-5 accent-amber-400" checked={state.settings.spectators} onChange={(e) => act('host:settings', { spectators: e.target.checked })} /></label>
          {state.settings.spectators && (
            <div className="flex items-center gap-3 mt-2"><QR data={mirrorUrl} size={110} /><div className="text-xs muted break-all">Open this on a TV or tablet to mirror the board.<br />{mirrorUrl}</div></div>
          )}
        </div>
        {msg && <div className="text-sm muted" role="status">{msg}</div>}
      </div>
      {confirm && <ConfirmDialog title={confirm.title} message={confirm.message} confirmLabel={confirm.label || 'Confirm'} danger onCancel={() => setConfirm(null)} onConfirm={() => { const c = confirm; setConfirm(null); c.run(); }} />}
    </div>
  );
}

function Seats({ seats }) {
  if (!seats.length) return null;
  return (
    <div>
      <h3 className="font-bold mb-1">Seat recovery codes</h3>
      <div className="text-xs muted mb-1">If someone loses their phone, they rejoin with the same name and this code, under “Lost your seat?”.</div>
      <div className="space-y-1" data-seats>
        {seats.map((x) => (
          <div key={x.id} className="panel2 rounded-lg px-2 py-1 flex justify-between text-sm"><span>{x.name}{x.takenOver ? ' (bot minding)' : x.connected ? '' : ' (offline)'}</span><b className="font-mono tracking-widest">{x.code}</b></div>
        ))}
      </div>
    </div>
  );
}

// Strict Mode rejected a play: offer the host a one-click, confirmed way to allow the word(s) for this house.
function RejectedToast({ r, onClose }) {
  const [asking, setAsking] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => { if (asking || msg) return undefined; const t = setTimeout(onClose, 20000); return () => clearTimeout(t); }, [r.id, asking, msg]); // eslint-disable-line react-hooks/exhaustive-deps
  const allow = async () => {
    const x = await emit('host:house', { op: 'add', words: r.words });
    if (x.error) { setMsg(x.error); setAsking(false); } else onClose();
  };
  return (
    <div className="absolute left-3 bottom-3 z-30 panel rounded-xl p-4 shadow-2xl max-w-sm pop" role="alert" data-rejected-toast>
      <div className="text-sm"><b>{r.player}</b> tried <b className="font-mono">{r.words.join(', ')}</b> and it's not in the dictionary.</div>
      {msg && <div className="bad text-xs">{msg}</div>}
      {!asking ? (
        <div className="flex gap-2 mt-2">
          <button className="btn btn-accent text-sm py-1" onClick={() => setAsking(true)}>Allow it as a house word</button>
          <button className="btn text-sm py-1" onClick={onClose}>Dismiss</button>
        </div>
      ) : (
        <div className="mt-2 text-sm">Add <b>{r.words.join(', ')}</b> permanently? They will be valid in every future game.
          <div className="flex gap-2 mt-2"><button className="btn btn-accent text-sm py-1" onClick={allow}>Yes, add</button><button className="btn text-sm py-1" onClick={() => setAsking(false)}>Cancel</button></div>
        </div>
      )}
    </div>
  );
}

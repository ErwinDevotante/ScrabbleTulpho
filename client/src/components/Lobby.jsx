import React, { useEffect, useState } from 'react';
import { emit } from '../socket.js';
import Icon from '../icons.jsx';
import TileWord, { Logo } from './TileWord.jsx';

export function buildUrls(ip, roomCode) {
  const port = window.location.port ? `:${window.location.port}` : '';
  const base = `${window.location.protocol}//${ip}${port}`;
  return { base, join: `${base}/join?room=${roomCode}`, mirror: `${base}/spectate?room=${roomCode}` };
}

export function QR({ data, size = 180, className = '' }) {
  if (!data) return null;
  return <img alt="QR code" className={`bg-white rounded-lg p-1 shrink-0 ${className}`} width={size} height={size} src={`/api/qr?data=${encodeURIComponent(data)}`} />;
}

/** Host IP picker (multi-NIC laptops). */
export function useLanIp() {
  const [info, setInfo] = useState(null);
  const [ip, setIp] = useState(() => localStorage.getItem('scrabble.ip') || '');
  useEffect(() => {
    fetch('/api/info').then((r) => r.json()).then((d) => {
      setInfo(d);
      const saved = localStorage.getItem('scrabble.ip');
      const valid = d.addresses.some((a) => a.address === saved);
      if (!valid) setIp(d.best);
    }).catch(() => setIp(window.location.hostname));
  }, []);
  const choose = (v) => { setIp(v); localStorage.setItem('scrabble.ip', v); };
  return { ip: ip || window.location.hostname, info, choose };
}

/** Share the join link: native share sheet where there is one, clipboard otherwise. */
function ShareLink({ url, code }) {
  const [msg, setMsg] = useState('');
  useEffect(() => { if (!msg) return undefined; const t = setTimeout(() => setMsg(''), 2500); return () => clearTimeout(t); }, [msg]);
  const share = async () => {
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ title: 'Join my Scrabble game', text: `Room ${code}`, url }); } catch { /* cancelled */ }
      return;
    }
    try { await navigator.clipboard.writeText(url); setMsg('Link copied'); } catch { setMsg('Select the link above to copy it'); }
  };
  return <button className="btn" onClick={share} aria-live="polite"><Icon name={msg ? 'check' : 'copy'} />{msg || 'Copy invite link'}</button>;
}

function Toggle({ label, hint, checked, onChange, disabled }) {
  return (
    <label className={`flex items-center justify-between gap-3 py-1.5 ${disabled ? 'opacity-50' : ''}`}>
      <span><span className="font-medium">{label}</span>{hint && <span className="block text-xs muted">{hint}</span>}</span>
      <input type="checkbox" className="w-5 h-5 accent-amber-400" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
function Select({ label, value, options, onChange }) {
  return (
    <label className="flex items-center justify-between gap-3 py-1.5">
      <span className="font-medium">{label}</span>
      <select className="panel2 rounded-lg px-2 py-1" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

export function HostLobby({ state, lan, onEnableAudio, audioReady }) {
  const s = state.settings;
  const set = (patch) => emit('host:settings', patch);
  const urls = buildUrls(lan.ip, state.roomCode);
  const [msg, setMsg] = useState('');
  const start = async () => { const r = await emit('host:start'); setMsg(r.error || ''); onEnableAudio(); };
  return (
    <div className="h-full grid grid-cols-1 lg:grid-cols-[1.1fr_1fr] gap-3 sm:gap-5 p-3 sm:p-5 overflow-auto scroll-thin">
      <section className="p-4 flex flex-col items-center justify-center text-center gap-5">
        <h1 className="text-2xl font-semibold">Join with this code</h1>
        <div style={{ fontSize: 'clamp(3.6rem, 8.5vw, 7.5rem)' }}><TileWord word={state.roomCode} /></div>
        <div className="flex flex-wrap gap-6 justify-center items-start">
          <div className="flex flex-col items-center gap-1">
            <QR data={urls.join} size={210} />
            <div className="font-semibold text-lg mt-1"><Icon name="phone" /> Scan to play</div>
          </div>
          <div className="flex flex-col items-center gap-1">
            <QR data={urls.mirror} size={120} />
            <div className="font-semibold mt-1"><Icon name="tv" /> Mirror the board</div>
          </div>
        </div>
        <div className="font-mono text-sm break-all muted select-all">{urls.join}</div>
        <ShareLink url={urls.join} code={state.roomCode} />
        {lan.info && lan.info.addresses.length > 1 && (
          <label className="text-sm flex items-center gap-2">
            Network adapter:
            <select className="panel2 rounded-lg px-2 py-1" value={lan.ip} onChange={(e) => lan.choose(e.target.value)}>
              {lan.info.addresses.map((a) => <option key={a.address} value={a.address}>{a.address} — {a.name}{a.virtual ? ' (virtual)' : ''}</option>)}
            </select>
          </label>
        )}
        <div className="muted max-w-md">{lan.info?.cloud ? 'Players can be in the room or anywhere else with a connection.' : "Phones must be on the same Wi-Fi. If they can't connect, allow Node.js through your firewall on private networks, and try another adapter above."}</div>
        {!audioReady && <button className="btn" onClick={onEnableAudio}><Icon name="sound" />Turn on sound</button>}
      </section>

      <section className="panel rounded-2xl p-5 sm:p-6 flex flex-col gap-4">
        <div>
          <h2 className="text-2xl font-bold mb-1">{state.players.length} of {state.maxPlayers} seats taken</h2>
          <div className="rule">
            {state.players.map((p) => (
              <div key={p.id} className="py-2 flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <b className="text-lg">{p.name}</b>{p.isBot ? <span className="muted"><Icon name="bot" /> {p.botLevel}</span> : !p.connected && <span className="bad text-sm">offline</span>}
                </span>
                <button className="bad text-sm p-1" onClick={() => emit('host:kick', { playerId: p.id })}>Remove</button>
              </div>
            ))}
            {state.players.length === 0 && <div className="muted">Nobody yet. Scan the code, or add a bot to play against.</div>}
          </div>
          {state.players.length < state.maxPlayers && (
            <div className="flex gap-2 mt-3 flex-wrap">
              {['easy', 'medium', 'hard'].map((l) => (
                <button key={l} className="btn text-sm" onClick={() => emit('host:addBot', { level: l })}><Icon name="plus" />{l[0].toUpperCase() + l.slice(1)} bot</button>
              ))}
            </div>
          )}
        </div>

        <div className="rule">
          <Toggle label="Up to 6 players" checked={s.sixPlayers} disabled={state.players.length > 4} onChange={(v) => set({ sixPlayers: v })}
            hint={state.players.length > 4 ? 'Remove players to go back to 4 seats' : 'House rule: same 100 tiles, so everyone gets fewer turns'} />
          <Select label="Word checking" value={s.mode} onChange={(v) => set({ mode: v })}
            options={[['strict', 'Strict (instant dictionary check)'], ['challenge', 'Classic Challenge (bluffing allowed)']]} />
          {s.mode === 'challenge' && (
            <Select label="Failed challenge penalty" value={s.challengePenalty} onChange={(v) => set({ challengePenalty: v })}
              options={[['double', 'Challenger loses next turn'], ['plus5', '+5 pts to player']]} />
          )}
          <Select label="Timer" value={s.timer} onChange={(v) => set({ timer: v })}
            options={[['off', 'Off'], ['turn', 'Per-turn countdown'], ['chess', 'Chess clock']]} />
          {s.timer === 'turn' && (
            <Select label="Seconds per turn" value={String(s.turnSeconds)} onChange={(v) => set({ turnSeconds: +v })}
              options={[['60', '60s'], ['90', '90s'], ['120', '120s'], ['180', '180s']]} />
          )}
          {s.timer === 'chess' && (
            <Select label="Minutes per player" value={String(s.chessMinutes)} onChange={(v) => set({ chessMinutes: +v })}
              options={[['10', '10 min'], ['15', '15 min'], ['25', '25 min'], ['30', '30 min']]} />
          )}
          <Select label="Dictionary" value={s.dictionary || state.dictionaries?.[0]?.id || ''} onChange={(v) => set({ dictionary: v })}
            options={(state.dictionaries || []).map((d) => [d.id, `${d.name} (${d.count.toLocaleString('en-US')} words)`])} />
          <ImportDictionary roomCode={state.roomCode} />
          <Toggle label="Include House Words" hint={`${state.houseCount || 0} custom word(s) saved`} checked={s.houseWords} onChange={(v) => set({ houseWords: v })} />
          <Select label="Tile tracker" value={s.tileInfo} onChange={(v) => set({ tileInfo: v })}
            options={[['hidden', 'Hidden'], ['count', 'Bag count only'], ['full', 'Full unseen breakdown']]} />
          <Toggle label="Opening tile draw" hint="Closest to A goes first; blank beats A" checked={s.openingDraw} onChange={(v) => set({ openingDraw: v })} />
          <Toggle label="Reveal unseen tiles when bag is empty" hint="Modern tournament rule" checked={s.revealUnseen} onChange={(v) => set({ revealUnseen: v })} />
          <Toggle label="Live score preview on phones" checked={s.livePreview} onChange={(v) => set({ livePreview: v })} />
          <Toggle label="Allow board mirrors / spectators" checked={s.spectators} onChange={(v) => set({ spectators: v })} />
        </div>

        <div className="sticky-start mt-auto">
          {msg && <div className="bad text-sm mb-2" role="alert">{msg}</div>}
          <button className="btn btn-accent text-xl py-4 w-full" disabled={state.players.length < 2} onClick={start}>
            {state.players.length < 2 ? `Add ${2 - state.players.length} more player${state.players.length ? '' : 's'} or bots to start` : 'Start game'}
          </button>
        </div>
      </section>
    </div>
  );
}

function ImportDictionary({ roomCode }) {
  const [st, setSt] = useState('');
  const [label, setLabel] = useState('');
  const pick = async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    const name = (label || f.name.replace(/\.[^.]+$/, '')).trim().slice(0, 30);
    if (!name) return;
    setSt('Importing…');
    try {
      const host = JSON.parse(localStorage.getItem('scrabble.host') || '{}');
      const r = await fetch('/api/dictionaries/import', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-dict-name': encodeURIComponent(name), 'x-room': roomCode, 'x-host-token': host.hostToken || '' }, body: f });
      const j = await r.json();
      setSt(r.ok ? `Imported ${j.name || name}: ${Number(j.count).toLocaleString('en-US')} words${j.definitions ? `, ${j.definitions} definitions` : ''}` : j.error || `Failed (${r.status})`);
    } catch { setSt('Import failed.'); }
  };
  return (
    <div className="py-1.5 text-sm">
      <input className="panel2 rounded-lg px-2 py-1 w-28 mr-2" placeholder="Name" maxLength={30} value={label} onChange={(e) => setLabel(e.target.value)} aria-label="New dictionary name" />
      <label className="btn inline-block cursor-pointer text-sm py-1"><Icon name="upload" /> Import a word list<input type="file" accept=".txt,text/plain" className="hidden" onChange={pick} data-import-dict /></label>
      <span className="muted ml-2" role="status">{st || 'A .txt file with one word per line'}</span>
    </div>
  );
}

export function JoinForm({ initialRoom, initialName, error, onJoin, busy }) {
  const [room, setRoom] = useState(initialRoom || '');
  const [name, setName] = useState(initialName || '');
  const [code, setCode] = useState('');
  return (
    <form
      className="join-form min-h-full flex flex-col justify-center gap-4 p-6 max-w-sm mx-auto w-full"
      onSubmit={(e) => { e.preventDefault(); onJoin(room.trim().toUpperCase(), name.trim(), code.length === 4 ? code : undefined); }}
    >
      <div className="text-center"><Logo size="clamp(1.8rem, 8.8vw, 2.5rem)" /></div>
      <label className="block">
        <span className="block mb-1">Room code</span>
        <input className="field display text-3xl font-bold tracking-[0.3em] pl-[calc(1rem+0.3em)] uppercase text-center" maxLength={4}
          value={room} onChange={(e) => setRoom(e.target.value.replace(/[^a-z]/gi, ''))} autoCapitalize="characters" autoComplete="off" />
      </label>
      <label className="block">
        <span className="block mb-1">Your name</span>
        <input className="field text-xl" maxLength={16} value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" />
      </label>
      <details className="text-sm muted">
        <summary className="cursor-pointer">Lost your seat? Recover it with your 4-digit code</summary>
        <div className="mt-2">Enter the <b>same name</b> as before and the code from Host controls on the shared screen.
          <input className="field mt-2 text-2xl text-center tracking-[0.5em]" inputMode="numeric" maxLength={4} placeholder="0000" aria-label="Seat recovery code"
            value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoComplete="off" />
        </div>
      </details>
      <button className="btn btn-accent text-xl py-3" disabled={busy || room.length !== 4 || !name.trim()}>{code.length === 4 ? 'Recover my seat' : 'Join game'}</button>
      {error && <div className="bad text-center">{error}</div>}
    </form>
  );
}

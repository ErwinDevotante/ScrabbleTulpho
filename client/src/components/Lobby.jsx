import React, { useEffect, useState } from 'react';
import { emit } from '../socket.js';

export function buildUrls(ip, roomCode) {
  const port = window.location.port ? `:${window.location.port}` : '';
  const base = `${window.location.protocol}//${ip}${port}`;
  return { base, join: `${base}/join?room=${roomCode}`, mirror: `${base}/spectate?room=${roomCode}` };
}

export function QR({ data, size = 180, className = '' }) {
  if (!data) return null;
  return <img alt="QR code" className={`bg-white rounded-xl p-1 ${className}`} width={size} height={size} src={`/api/qr?data=${encodeURIComponent(data)}`} />;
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
    <div className="h-full grid grid-cols-1 lg:grid-cols-[1.1fr_1fr] gap-5 p-5 overflow-auto scroll-thin">
      <section className="panel rounded-3xl p-6 flex flex-col items-center text-center gap-3">
        <div className="muted uppercase tracking-widest text-sm">Room code</div>
        <div className="text-7xl font-black tracking-[0.2em] accent">{state.roomCode}</div>
        <div className="flex flex-wrap gap-6 justify-center items-start">
          <div className="flex flex-col items-center gap-1">
            <QR data={urls.join} size={210} />
            <div className="font-bold">📱 Scan to join as a player</div>
          </div>
          <div className="flex flex-col items-center gap-1">
            <QR data={urls.mirror} size={140} />
            <div className="font-semibold text-sm">📺 Mirror the board<br /><span className="muted font-normal">(TV, tablet, Android app)</span></div>
          </div>
        </div>
        <div className="font-mono text-sm break-all muted">{urls.join}</div>
        {lan.info && lan.info.addresses.length > 1 && (
          <label className="text-sm flex items-center gap-2">
            Network adapter:
            <select className="panel2 rounded-lg px-2 py-1" value={lan.ip} onChange={(e) => lan.choose(e.target.value)}>
              {lan.info.addresses.map((a) => <option key={a.address} value={a.address}>{a.address} — {a.name}{a.virtual ? ' (virtual)' : ''}</option>)}
            </select>
          </label>
        )}
        <div className="text-xs muted max-w-md">{lan.info?.cloud ? 'Scan the QR code or open the link on any phone or tablet — works from anywhere.' : "Phones must be on the same Wi-Fi. If they can't connect, allow Node.js through your firewall on private networks, and try another adapter above."}</div>
        {!audioReady && <button className="btn" onClick={onEnableAudio}>🔊 Enable sound</button>}
      </section>

      <section className="panel rounded-3xl p-6 flex flex-col gap-4">
        <div>
          <h2 className="text-xl font-bold mb-2">Players ({state.players.length}/4)</h2>
          <div className="space-y-2">
            {state.players.map((p) => (
              <div key={p.id} className="panel2 rounded-xl px-3 py-2 flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <span className={`w-2.5 h-2.5 rounded-full ${p.connected ? 'bg-emerald-400' : 'bg-rose-500'}`} />
                  <b>{p.name}</b>{p.isBot && <span className="text-xs muted">🤖 {p.botLevel}</span>}
                </span>
                <button className="text-rose-300 text-sm" onClick={() => emit('host:kick', { playerId: p.id })}>Remove</button>
              </div>
            ))}
            {state.players.length === 0 && <div className="muted">Waiting for players to scan the QR code…</div>}
          </div>
          {state.players.length < 4 && (
            <div className="flex gap-2 mt-3 flex-wrap">
              {['easy', 'medium', 'hard'].map((l) => (
                <button key={l} className="btn text-sm" onClick={() => emit('host:addBot', { level: l })}>+ {l[0].toUpperCase() + l.slice(1)} bot</button>
              ))}
            </div>
          )}
        </div>

        <div className="divide-y divide-white/5">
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

        <button className="btn btn-accent text-xl py-4 mt-auto" disabled={state.players.length < 2} onClick={start}>
          Start game ▶
        </button>
        {msg && <div className="text-rose-300 text-sm">{msg}</div>}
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
      const text = await f.text();
      const host = JSON.parse(localStorage.getItem('scrabble.host') || '{}');
      const r = await fetch('/api/dictionaries/import', { method: 'POST', headers: { 'content-type': 'application/json', 'x-room': roomCode, 'x-host-token': host.hostToken || '' }, body: JSON.stringify({ name, text }) });
      const j = await r.json();
      setSt(r.ok ? `Imported ${j.name || name}: ${Number(j.count).toLocaleString('en-US')} words${j.definitions ? `, ${j.definitions} definitions` : ''}` : j.error || `Failed (${r.status})`);
    } catch { setSt('Import failed.'); }
  };
  return (
    <div className="py-1.5 text-sm">
      <input className="panel2 rounded-lg px-2 py-1 w-28 mr-2" placeholder="Name (CSW24)" maxLength={30} value={label} onChange={(e) => setLabel(e.target.value)} aria-label="New dictionary name" />
      <label className="btn inline-block cursor-pointer text-sm py-1">⬆ Import dictionary (.txt)<input type="file" accept=".txt,text/plain" className="hidden" onChange={pick} data-import-dict /></label>
      <span className="muted ml-2" role="status">{st || 'Plain list or WORD⇥definition export'}</span>
    </div>
  );
}

export function JoinForm({ initialRoom, initialName, error, onJoin, busy }) {
  const [room, setRoom] = useState(initialRoom || '');
  const [name, setName] = useState(initialName || '');
  const [code, setCode] = useState('');
  return (
    <form
      className="h-full flex flex-col justify-center gap-4 p-6 max-w-sm mx-auto w-full"
      onSubmit={(e) => { e.preventDefault(); onJoin(room.trim().toUpperCase(), name.trim(), code.length === 4 ? code : undefined); }}
    >
      <h1 className="text-4xl font-black text-center">SCRABBLE <span className="accent">LAN</span></h1>
      <label className="block">
        <span className="muted text-sm">Room code</span>
        <input className="panel2 w-full rounded-xl px-4 py-3 text-3xl font-black tracking-[0.3em] uppercase text-center" maxLength={4}
          value={room} onChange={(e) => setRoom(e.target.value.replace(/[^a-z]/gi, ''))} autoCapitalize="characters" autoComplete="off" />
      </label>
      <label className="block">
        <span className="muted text-sm">Your name</span>
        <input className="panel2 w-full rounded-xl px-4 py-3 text-xl" maxLength={16} value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" />
      </label>
      <details className="text-sm muted">
        <summary className="cursor-pointer">Lost your seat? Recover it with your 4-digit code</summary>
        <div className="mt-2">Enter the <b>same name</b> as before and the code the host sees under ☰ → Seats.
          <input className="panel2 w-full rounded-xl px-4 py-2 mt-2 text-2xl text-center tracking-[0.5em] text-white" inputMode="numeric" maxLength={4} placeholder="0000" aria-label="Seat recovery code"
            value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoComplete="off" />
        </div>
      </details>
      <button className="btn btn-accent text-xl py-3" disabled={busy || room.length !== 4 || !name}>{code.length === 4 ? 'Recover my seat' : 'Join game'}</button>
      {error && <div className="text-rose-300 text-center">{error}</div>}
    </form>
  );
}

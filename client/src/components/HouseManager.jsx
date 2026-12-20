import React, { useEffect, useState } from 'react';
import { emit } from '../socket.js';

// Compact house-dictionary manager (Host Controls). Words persist in data/custom-words.txt on the host machine.
export default function HouseManager({ enabled }) {
  const [words, setWords] = useState([]);
  const [w, setW] = useState('');
  const [d, setD] = useState('');
  const [msg, setMsg] = useState('');
  const load = async () => { const r = await emit('host:house', { op: 'list' }); if (r.words) setWords(r.words); };
  useEffect(() => { load(); }, []);
  const add = async (e) => {
    e.preventDefault();
    const r = await emit('host:house', { op: 'add', word: w, definition: d });
    setMsg(r.error || `Added ${r.added?.join(', ')}`);
    if (r.words) setWords(r.words);
    if (!r.error) { setW(''); setD(''); }
  };
  const del = async (x) => { const r = await emit('host:house', { op: 'remove', word: x }); setMsg(r.error || `Removed ${x}`); if (r.words) setWords(r.words); };
  return (
    <div data-house-manager>
      <h3 className="font-bold mb-1">House dictionary <span className="muted text-xs font-normal">({words.length}{enabled ? '' : ' · currently OFF in lobby settings'})</span></h3>
      <form className="flex gap-1.5 mb-2" onSubmit={add}>
        <input className="panel2 rounded-lg px-2 py-1 w-24 uppercase" placeholder="WORD" maxLength={15} value={w} onChange={(e) => setW(e.target.value.replace(/[^a-z]/gi, ''))} aria-label="House word" />
        <input className="panel2 rounded-lg px-2 py-1 flex-1 min-w-0" placeholder="definition (optional)" maxLength={200} value={d} onChange={(e) => setD(e.target.value)} aria-label="House word definition" />
        <button className="btn px-3 py-1" disabled={w.length < 2}>Add</button>
      </form>
      <div className="max-h-36 overflow-auto scroll-thin space-y-1">
        {words.map((x) => (
          <div key={x.word} className="panel2 rounded-lg px-2 py-1 flex items-center gap-2 text-sm">
            <b className="font-mono">{x.word}</b><span className="muted truncate flex-1">{x.definition}</span>
            <button className="text-rose-300" aria-label={`Remove ${x.word}`} onClick={() => del(x.word)}>✕</button>
          </div>
        ))}
        {!words.length && <div className="muted text-sm">No house words yet.</div>}
      </div>
      {msg && <div className="text-xs muted mt-1" role="status">{msg}</div>}
    </div>
  );
}

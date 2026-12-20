import React, { useEffect, useRef, useState } from 'react';
import { fetchLookup } from '../lookupClient.js';
import ScoreBreakdown from './ScoreBreakdown.jsx';

const SHOW = 3; // senses shown per part of speech before "show more"

function Badge({ status, hasEntries }) {
  if (status === 'valid-defined') return <span className="wp-badge ok">✓ Valid word · definition available</span>;
  if (status === 'valid-undefined') return <span className="wp-badge ok2">✓ Valid word · no definition in the offline dictionary</span>;
  return <span className="wp-badge bad">✗ Not a valid Scrabble word{hasEntries ? ' (dictionary entry only)' : ''}</span>;
}

function Entry({ word, onPick }) {
  const [res, setRes] = useState(null);
  const [err, setErr] = useState(false);
  const [more, setMore] = useState({});
  useEffect(() => {
    let live = true;
    setRes(null); setErr(false); setMore({});
    fetchLookup(word).then((r) => live && setRes(r)).catch(() => live && setErr(true));
    return () => { live = false; };
  }, [word]);

  if (err) return <div className="muted text-sm">Lookup is unavailable right now (can't reach the game server). This does not change whether a word is valid.</div>;
  if (!res) return <div className="muted text-sm">Looking up {word}…</div>;
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-2xl font-black tracking-wider">{res.word}</span>
        {res.pronunciation && <span className="muted font-mono" title="Approximate IPA (CMU Pronouncing Dictionary)">/{res.pronunciation}/</span>}
      </div>
      <div className="mt-1"><Badge status={res.status} hasEntries={res.entries.length > 0} /></div>
      {res.inflectionOf && res.entries.length > 0 && (
        <div className="text-sm muted mt-2">Inflected form of <button className="underline accent" onClick={() => onPick?.(res.inflectionOf)}>{res.inflectionOf}</button></div>
      )}
      {res.entries.map((e) => {
        const open = more[e.pos];
        const senses = open ? e.senses : e.senses.slice(0, SHOW);
        return (
          <div key={e.pos} className="mt-2">
            {e.partOfSpeech && <div className="text-xs uppercase tracking-wider accent font-bold">{e.partOfSpeech}</div>}
            <ol className="list-decimal pl-5 space-y-1">
              {senses.map((s, i) => (
                <li key={i} className="text-sm">
                  {s.definition}
                  {s.examples[0] && <div className="muted italic">“{s.examples[0]}”</div>}
                  {s.synonyms.length > 0 && <div className="text-xs muted">Synonyms: {s.synonyms.join(', ')}</div>}
                </li>
              ))}
            </ol>
            {e.senses.length > SHOW && <button className="text-xs underline muted ml-5 mt-1" onClick={() => setMore((m) => ({ ...m, [e.pos]: !open }))}>{open ? 'Show fewer' : `Show ${e.senses.length - SHOW} more`}</button>}
          </div>
        );
      })}
      {res.source === 'custom' && <div className="text-xs muted mt-1">Custom entry (data/definitions.json)</div>}
      {res.status === 'valid-undefined' && <div className="text-xs muted mt-2">Scrabble validity comes from the official word list, not from this dictionary.</div>}
      {res.status === 'invalid' && res.suggestions?.length > 0 && (
        <div className="mt-2 text-sm muted">Playable words starting {res.word.slice(0, 3)}: {res.suggestions.map((s) => <button key={s} className="underline accent mr-2" onClick={() => onPick?.(s)}>{s}</button>)}</div>
      )}
    </div>
  );
}

function Search({ initial = '' }) {
  const [q, setQ] = useState(initial);
  const [word, setWord] = useState(initial);
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const go = (w) => { const clean = String(w).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 30); setQ(clean); setWord(clean); };
  return (
    <div>
      <form className="flex gap-2 mb-2" onSubmit={(e) => { e.preventDefault(); go(q); }}>
        <input ref={ref} value={q} onChange={(e) => setQ(e.target.value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 30))}
          className="flex-1 min-w-0 rounded-xl px-3 py-2 panel2 text-lg font-bold tracking-wider outline-none focus:ring-2 ring-amber-400"
          placeholder="Type a word…" aria-label="Word to look up" autoCapitalize="characters" autoCorrect="off" spellCheck="false" />
        <button className="btn btn-accent" type="submit" disabled={!q}>Look up</button>
      </form>
      {word ? <Entry word={word} onPick={go} /> : <div className="muted text-sm">Search any English word — works offline and doesn't touch the board.</div>}
    </div>
  );
}

/**
 * Word panel. `words` = [{dir, word, cells}] (from the board or a history entry). With no words it opens in
 * search mode. `entry` (a history entry) adds the score breakdown.
 */
export default function WordPanel({ words = [], idx = 0, onIdx, entry, onClose, placement = 'bottom', className = '' }) {
  const [tab, setTab] = useState(words.length ? 'word' : 'search');
  const [showScore, setShowScore] = useState(false);
  const bodyRef = useRef(null);
  useEffect(() => { if (showScore) setTimeout(() => bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: 'smooth' }), 30); }, [showScore]);
  useEffect(() => { setTab(words.length ? 'word' : 'search'); setShowScore(false); }, [words]);
  const cur = words[Math.min(idx, words.length - 1)];
  return (
    <div className={`word-lookup panel rounded-2xl p-3 shadow-2xl ${placement === 'top' ? 'at-top' : ''} ${className}`} role="dialog" aria-label="Word lookup" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2 mb-2 shrink-0">
        <div className="flex gap-1 flex-wrap flex-1 min-w-0">
          {words.map((w, i) => (
            <button key={`${w.dir}-${w.word}-${i}`} className={`btn px-2.5 py-1 text-sm ${tab === 'word' && i === idx ? 'btn-accent' : ''}`}
              onClick={() => { setTab('word'); onIdx?.(i); }} aria-pressed={tab === 'word' && i === idx}>
              {w.dir === 'V' ? '↓' : '→'} {w.word.length > 12 ? `${w.word.slice(0, 11)}…` : w.word}
            </button>
          ))}
          <button className={`btn px-2.5 py-1 text-sm ${tab === 'search' ? 'btn-accent' : ''}`} onClick={() => setTab('search')} aria-label="Search any word">🔍 Search</button>
        </div>
        <button className="btn px-3 py-1" onClick={onClose} aria-label="Close word lookup">✕</button>
      </div>
      <div className="wp-body" ref={bodyRef}>
      {words.length > 1 && tab === 'word' && <div className="text-xs muted mb-1">{entry ? 'Words formed by this move' : 'This tile is part of two words'} — choose one to highlight it on the board.</div>}
      {tab === 'word' && cur ? <Entry word={cur.word} /> : <Search />}
      {tab === 'word' && entry && (
        <div className="mt-3">
          <button className="btn px-3 py-1 text-sm" onClick={() => setShowScore((v) => !v)} aria-expanded={showScore}>{showScore ? 'Hide' : 'Show'} score breakdown · {entry.score + (entry.bonus || 0)} pts</button>
          {showScore && <div className="mt-2"><ScoreBreakdown words={entry.words || []} bingoBonus={entry.bingoBonus || 0} bonus={entry.bonus || 0} total={(entry.score || 0) + (entry.bonus || 0)} /></div>}
        </div>
      )}
      </div>
    </div>
  );
}

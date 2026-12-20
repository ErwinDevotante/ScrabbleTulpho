import React from 'react';

const REASONS = { out: 'A player went out', scoreless: '6 scoreless turns in a row', host: 'Ended by host', forfeit: 'Not enough players' };

function Award({ icon, title, children }) {
  return (
    <div className="panel2 rounded-2xl p-3 pop">
      <div className="text-xs uppercase tracking-wider muted">{icon} {title}</div>
      <div className="font-bold text-lg leading-tight mt-1">{children || <span className="muted font-normal">—</span>}</div>
    </div>
  );
}

const MEDAL = ['🥇', '🥈', '🥉'];

/** Full match history: every turn with player, word, score and turn number. */
function MatchHistory({ moves = [], onSelect, standings }) {
  const totals = {};
  const rows = moves.map((m) => { totals[m.playerId] = (totals[m.playerId] || 0) + (m.score || 0); return { ...m, running: totals[m.playerId] }; });
  if (!rows.length) return <div className="muted text-sm">No moves were played.</div>;
  return (
    <ol className="text-sm divide-y divide-white/5" aria-label="Match history">
      {rows.map((m) => {
        const clickable = onSelect && m.type === 'play' && m.cells?.length;
        const Tag = clickable ? 'button' : 'div';
        return (
          <li key={m.i}>
            <Tag className={`w-full text-left flex items-center gap-2 py-1 px-1 ${clickable ? 'hover:bg-white/10' : ''}`} onClick={clickable ? () => onSelect(m) : undefined}>
              <span className="muted tabular-nums w-8 shrink-0">#{m.i}</span>
              <span className="w-24 truncate shrink-0">{m.name}</span>
              <span className="flex-1 min-w-0 truncate">
                {m.type === 'play' ? <><b>{m.word}</b>{m.extra > 0 && <span className="muted"> +{m.extra}</span>}{m.bingo && <span className="accent"> BINGO</span>} <span className="muted text-xs">{m.coord}</span></>
                  : <span className="muted">{{ pass: 'passed', skip: 'skipped by host', timeout: 'timed out', exchange: 'exchanged tiles', lostTurn: 'lost turn', challenged: 'play challenged off', kick: 'left the game' }[m.type] || m.type}</span>}
              </span>
              <span className="font-bold tabular-nums w-10 text-right">{m.score ? `+${m.score}` : ''}</span>
              <span className="muted tabular-nums w-12 text-right text-xs" title="Running total from plays">{m.running}</span>
            </Tag>
          </li>
        );
      })}
    </ol>
  );
}

export default function AwardsModal({ end, compact = false, youId, onNewGame, onClose, onSelectMove }) {
  if (!end) return null;
  const a = end.awards || {};
  const winner = end.standings[0];
  if (compact) {
    const rank = end.standings.findIndex((s) => s.id === youId) + 1;
    return (
      <div className="flex flex-col items-center justify-center gap-3 p-6 text-center h-full">
        <div className="text-6xl">{rank === 1 ? '🏆' : '🎲'}</div>
        <div className="text-2xl font-black">{rank === 1 ? 'You win!' : `${winner.name} wins`}</div>
        {rank > 0 && <div className="muted">You placed #{rank} with {end.standings[rank - 1].final} pts</div>}
        <div className="w-full max-w-xs mt-2 space-y-1">
          {end.standings.map((s, i) => (
            <div key={s.id} className={`flex justify-between rounded-lg px-3 py-2 ${s.id === youId ? 'glow' : 'panel2'}`}>
              <span>{i + 1}. {s.name}</span><span className="font-bold">{s.final}</span>
            </div>
          ))}
        </div>
        <details className="w-full max-w-xs text-left mt-2">
          <summary className="cursor-pointer btn text-center">Match history ({end.matchHistory?.length || 0} turns)</summary>
          <div className="panel2 rounded-xl p-2 mt-2 max-h-72 overflow-auto scroll-thin"><MatchHistory moves={end.matchHistory} /></div>
        </details>
        <div className="muted text-sm">Awards are on the host screen.</div>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
      <div className="panel rounded-3xl p-6 w-full max-w-5xl max-h-full overflow-auto scroll-thin">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="muted text-sm">{REASONS[end.reason] || 'Game over'}</div>
            <h2 className="text-4xl font-black">🏆 {winner?.name} wins!</h2>
          </div>
          <div className="flex gap-2">
            {onClose && <button className="btn" onClick={onClose}>View board</button>}
            {onNewGame && <button className="btn btn-accent" onClick={onNewGame}>New game</button>}
          </div>
        </div>

        <div className="podium" aria-label="Podium" data-podium>
          {[1, 0, 2].filter((i) => end.standings[i]).map((i) => (
            <div key={end.standings[i].id} style={{ height: 70 + (3 - i) * 28, animationDelay: `${(2 - i) * 0.15}s` }}>
              <div className="text-2xl">{MEDAL[i]}</div><div className="font-bold truncate">{end.standings[i].name}</div><div className="accent font-black">{end.standings[i].final}</div>
            </div>
          ))}
        </div>
        <table className="w-full mt-2 text-left">
          <thead className="muted text-xs uppercase">
            <tr><th className="py-1">#</th><th>Player</th><th>Score</th><th>Rack left</th><th>Adjust</th><th className="text-right">Final</th></tr>
          </thead>
          <tbody>
            {end.standings.map((s, i) => (
              <tr key={s.id} className="border-t border-white/10">
                <td className="py-2">{MEDAL[i] || i + 1}</td>
                <td className="font-semibold">{s.name}{s.isBot && ' 🤖'}</td>
                <td>{s.pre}</td>
                <td className="font-mono">{s.rack.join(' ') || '—'}</td>
                <td className="text-sm">
                  {s.bonus ? <span className="text-emerald-400">+{s.bonus} </span> : null}
                  {s.id !== end.outPlayerId && s.rackSum ? <span className="text-rose-400">−{s.rackSum} </span> : null}
                  {s.overtime ? <span className="text-rose-400">−{s.overtime} overtime</span> : null}
                </td>
                <td className="text-right text-2xl font-black">{s.final}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mt-5">
          <Award icon="🔥" title="Highest-scoring word">
            {a.highestWord && <>{a.highestWord.word} <span className="accent">{a.highestWord.score}</span><div className="text-sm muted font-normal">{a.highestWord.name}</div></>}
          </Award>
          <Award icon="✚" title="Best cross-word">
            {a.bestCross && <>{a.bestCross.word} <span className="accent">{a.bestCross.score}</span><div className="text-sm muted font-normal">{a.bestCross.name}</div></>}
          </Award>
          <Award icon="🎯" title="Bingos">
            {a.bingos?.some((b) => b.count) ? a.bingos.filter((b) => b.count).map((b) => <div key={b.name} className="text-base">{b.name}: {b.count}</div>) : null}
          </Award>
          <Award icon="⚖️" title="Sharpest challenger">
            {a.sharpestChallenger && <>{a.sharpestChallenger.name} <span className="text-sm muted font-normal">({a.sharpestChallenger.v} upheld)</span></>}
          </Award>
          <Award icon="🃏" title="Biggest bluffer">
            {a.biggestBluffer && <>{a.biggestBluffer.name} <span className="text-sm muted font-normal">({a.biggestBluffer.v} got through)</span></>}
          </Award>
          <Award icon="⚡" title="Speed demon">
            {a.speedDemon && <>{a.speedDemon.name} <span className="text-sm muted font-normal">({(a.speedDemon.avgMs / 1000).toFixed(1)}s avg)</span></>}
          </Award>
        </div>

        <h3 className="mt-5 mb-2 font-bold">📜 Match history <span className="muted font-normal text-xs">· {end.matchHistory?.length || 0} turns{onSelectMove ? ' · tap a play to see it on the board' : ''}</span></h3>
        <div className="panel2 rounded-2xl p-2 max-h-64 overflow-auto scroll-thin"><MatchHistory moves={end.matchHistory} onSelect={onSelectMove} /></div>

        <h3 className="mt-5 mb-2 font-bold">💡 Best moves you missed</h3>
        {a.missed?.length ? (
          <div className="grid md:grid-cols-3 gap-3">
            {a.missed.map((m, i) => (
              <div key={i} className="panel2 rounded-2xl p-3">
                <div className="text-sm muted">{m.name} · turn {m.turn}</div>
                <div className="text-sm">Played <b>{m.played}</b> for {m.playedScore}</div>
                <div className="text-lg font-black mt-1">{m.bestWord} <span className="accent">{m.bestScore}</span></div>
                <div className="text-xs muted">at {m.coord} (+{m.diff})</div>
              </div>
            ))}
          </div>
        ) : <div className="muted text-sm">No missed opportunities found (or still analysing).</div>}
      </div>
    </div>
  );
}

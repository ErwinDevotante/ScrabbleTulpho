import React from 'react';
import Icon from '../icons.jsx';

const REASONS = { out: 'A player went out', host: 'Ended by host', forfeit: 'Not enough players' };

function Award({ icon, title, children }) {
  if (!children) return null; // nothing to celebrate, nothing to show
  return (
    <div className="py-3 flex gap-3">
      <Icon name={icon} className="accent text-xl mt-1" />
      <div><div className="muted">{title}</div><div className="font-bold text-xl leading-tight">{children}</div></div>
    </div>
  );
}

/** Names of everyone who won: more than one only for a true tie (same final and same pre-adjustment score). */
export function winnersOf(end) {
  const ids = end.winnerIds || [end.winnerId];
  return end.standings.filter((s) => ids.includes(s.id));
}


/** Full match history: every turn with player, word, score and turn number. */
function MatchHistory({ moves = [], onSelect, compact }) {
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
              <span className={`${compact ? 'w-16' : 'w-24'} truncate shrink-0`}>{m.name}</span>
              <span className="flex-1 min-w-0 truncate">
                {m.type === 'play' ? <><b>{m.word}</b>{m.extra > 0 && <span className="muted"> +{m.extra}</span>}{m.bingo && <span className="accent"> all 7</span>} {!compact && <span className="muted text-xs">{m.coord}</span>}</>
                  : <span className="muted">{{ pass: 'passed', skip: 'skipped by host', timeout: 'timed out', exchange: compact ? 'exchanged' : 'exchanged tiles', lostTurn: 'lost turn', challenged: 'play challenged off', kick: 'left the game' }[m.type] || m.type}</span>}
              </span>
              <span className="font-bold tabular-nums w-10 text-right">{m.score ? `+${m.score}` : ''}</span>
              {!compact && <span className="muted tabular-nums w-12 text-right text-xs" title="Running total from plays">{m.running}</span>}
            </Tag>
          </li>
        );
      })}
    </ol>
  );
}

export default function AwardsModal({ end, compact = false, youId, onNewGame, onRematch, onClose, onSelectMove }) {
  if (!end) return null;
  const a = end.awards || {};
  const winners = winnersOf(end);
  const names = winners.map((w) => w.name).join(' & ');
  const headline = winners.length > 1 ? `${names} tie!` : `${names} wins!`;
  if (compact) {
    const won = winners.some((w) => w.id === youId);
    const rank = won ? 1 : end.standings.findIndex((s) => s.id === youId) + 1;
    const mine = end.standings.find((s) => s.id === youId);
    return (
      <div className="flex flex-col items-center justify-center gap-3 p-6 text-center min-h-full">
        {won && <div className="text-6xl accent"><Icon name="trophy" /></div>}
        <div className="text-2xl font-black">{won ? (winners.length > 1 ? "It's a tie!" : 'You win!') : headline}</div>
        {mine && <div className="muted">You placed #{rank} with {mine.final} pts</div>}
        <div className="w-full max-w-xs mt-2 space-y-1">
          {end.standings.map((s, i) => (
            <div key={s.id} className={`flex justify-between rounded-lg px-3 py-2 text-lg ${s.id === youId ? 'btn-accent' : ''}`}>
              <span>{i + 1}. {s.name}</span><span className="font-bold">{s.final}</span>
            </div>
          ))}
        </div>
        <details className="w-full max-w-xs text-left mt-2">
          <summary className="cursor-pointer btn text-center">Match history ({end.matchHistory?.length || 0} turns)</summary>
          <div className="panel2 rounded-xl p-2 mt-2 max-h-72 overflow-auto scroll-thin"><MatchHistory moves={end.matchHistory} compact /></div>
        </details>
        <div className="muted text-sm">Full awards are on the shared board. Stay here: the next game starts on this phone too.</div>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
      <div className="panel rounded-3xl p-6 w-full max-w-5xl max-h-full overflow-auto scroll-thin">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="muted text-sm">{end.reason === 'scoreless' ? `${end.scorelessLimit || 6} scoreless turns in a row` : REASONS[end.reason] || 'Game over'}</div>
            <h2 className="text-3xl sm:text-5xl font-bold break-words">{headline}</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            {onClose && <button className="btn" onClick={onClose}>View board</button>}
            {onNewGame && <button className="btn" onClick={onNewGame}>Back to lobby</button>}
            {onRematch && <button className="btn btn-accent" onClick={onRematch} title="Same players and rules"><Icon name="again" />Rematch</button>}
          </div>
        </div>

        <div className="podium" aria-label="Podium" data-podium>
          {[1, 0, 2].filter((i) => end.standings[i]).map((i) => (
            <div key={end.standings[i].id} className={i === 0 ? 'first' : ''} style={{ height: 88 + (2 - i) * 26 }}>
              <div className="score text-3xl">{i + 1}</div><div className="font-bold truncate">{end.standings[i].name}</div><div className="accent font-black">{end.standings[i].final}</div>
            </div>
          ))}
        </div>
        <div className="overflow-x-auto">
        <table className="w-full mt-2 text-left">
          <thead className="muted text-sm">
            <tr><th className="py-1">#</th><th>Player</th><th>Score</th><th>Rack left</th><th>Adjust</th><th className="text-right">Final</th></tr>
          </thead>
          <tbody>
            {end.standings.map((s, i) => (
              <tr key={s.id} className="border-t border-white/10">
                <td className="py-2">{i + 1}</td>
                <td className="font-semibold">{s.name}{s.isBot && <> <Icon name="bot" className="muted" /></>}</td>
                <td>{s.pre}</td>
                <td className="font-mono whitespace-nowrap">{s.rack.map((l) => (l === '?' ? '_' : l)).join('') || '—'}</td>
                <td className="text-sm">
                  {s.bonus ? <span className="good">+{s.bonus} </span> : null}
                  {s.id !== end.outPlayerId && s.rackSum ? <span className="bad">−{s.rackSum} </span> : null}
                  {s.overtime ? <span className="bad">−{s.overtime} overtime</span> : null}
                </td>
                <td className="text-right text-2xl font-black">{s.final}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>

        <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-x-6 mt-4">
          <Award icon="fire" title="Highest-scoring word">
            {a.highestWord && <>{a.highestWord.word} <span className="accent">{a.highestWord.score}</span><div className="text-sm muted font-normal">{a.highestWord.name}</div></>}
          </Award>
          <Award icon="plus" title="Best cross-word">
            {a.bestCross && <>{a.bestCross.word} <span className="accent">{a.bestCross.score}</span><div className="text-sm muted font-normal">{a.bestCross.name}</div></>}
          </Award>
          <Award icon="target" title="All seven tiles played">
            {a.bingos?.some((b) => b.count) ? a.bingos.filter((b) => b.count).map((b) => <div key={b.name} className="text-base">{b.name}: {b.count}</div>) : null}
          </Award>
          <Award icon="gavel" title="Sharpest challenger">
            {a.sharpestChallenger && <>{a.sharpestChallenger.name} <span className="text-sm muted font-normal">({a.sharpestChallenger.v} upheld)</span></>}
          </Award>
          <Award icon="bluff" title="Biggest bluffer">
            {a.biggestBluffer && <>{a.biggestBluffer.name} <span className="text-sm muted font-normal">({a.biggestBluffer.v} got through)</span></>}
          </Award>
          <Award icon="speed" title="Fastest player">
            {a.speedDemon && <>{a.speedDemon.name} <span className="text-sm muted font-normal">({(a.speedDemon.avgMs / 1000).toFixed(1)}s avg)</span></>}
          </Award>
        </div>

        <h3 className="mt-5 mb-2 font-bold text-xl">Every turn {onSelectMove && <span className="muted font-normal text-sm">Tap a play to see it on the board</span>}</h3>
        <div className="panel2 rounded-2xl p-2 max-h-64 overflow-auto scroll-thin"><MatchHistory moves={end.matchHistory} onSelect={onSelectMove} /></div>

        <h3 className="mt-5 mb-2 font-bold text-xl">Best moves you missed</h3>
        {a.missed?.length ? (
          <div className="grid md:grid-cols-3 gap-3">
            {a.missed.map((m, i) => (
              <div key={i} className="panel2 rounded-2xl p-3">
                <div className="text-sm muted">{m.name}, turn {m.turn}</div>
                <div className="text-sm">Played <b>{m.played}</b> for {m.playedScore}</div>
                <div className="text-lg font-black mt-1">{m.bestWord} <span className="accent">{m.bestScore}</span></div>
                <div className="text-xs muted">at {m.coord} (+{m.diff})</div>
              </div>
            ))}
          </div>
        ) : <div className="muted text-sm">Nobody missed a better move. (Or the analysis is still running.)</div>}
      </div>
    </div>
  );
}

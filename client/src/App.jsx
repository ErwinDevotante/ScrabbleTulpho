import React, { useEffect } from 'react';
import { applyTheme, getTheme } from './theme.js';
import HostView from './components/HostView.jsx';
import PlayerView from './components/PlayerView.jsx';
import { Logo } from './components/TileWord.jsx';

export default function App() {
  useEffect(() => { applyTheme(getTheme()); }, []);
  const path = window.location.pathname;
  if (path.startsWith('/host')) return <HostView />;
  if (path.startsWith('/spectate')) return <HostView spectator />;
  if (path.startsWith('/play') || path.startsWith('/join')) return <PlayerView />;
  return (
    <main className="h-dvh-lock table-top flex flex-col items-center justify-center gap-6 p-6 text-center">
      <Logo />
      <p className="max-w-md text-lg">One shared board on a laptop, tablet or TV. Everyone else keeps their tiles on their own phone.</p>
      <div className="flex flex-wrap justify-center gap-4">
        <a className="btn btn-accent text-lg px-6 py-3" href="/host">Host a game</a>
        <a className="btn text-lg px-6 py-3" href="/join">Join with a code</a>
      </div>
    </main>
  );
}

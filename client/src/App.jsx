import React from 'react';
import HostView from './components/HostView.jsx';
import PlayerView from './components/PlayerView.jsx';

export default function App() {
  const path = window.location.pathname;
  if (path.startsWith('/host')) return <HostView />;
  if (path.startsWith('/spectate')) return <HostView spectator />;
  if (path.startsWith('/play') || path.startsWith('/join')) return <PlayerView />;
  return (
    <div className="h-dvh-lock flex flex-col items-center justify-center gap-6 p-6 text-center">
      <h1 className="text-5xl font-black tracking-tight">SCRABBLE <span className="accent">LAN</span></h1>
      <p className="muted max-w-md">Run the board on this laptop or TV. Players join on their phones over the same Wi-Fi.</p>
      <div className="flex gap-4">
        <a className="btn btn-accent text-lg px-6 py-3" href="/host">Open Host Board</a>
        <a className="btn text-lg px-6 py-3" href="/join">Join as Player</a>
      </div>
    </div>
  );
}

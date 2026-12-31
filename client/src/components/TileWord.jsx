import React from 'react';
import { LETTER_VALUES } from '@shared/tileDistribution.js';

/** A word set in tiles. Size it with font-size: one tile is 1em. */
export default function TileWord({ word, className = '', style }) {
  return (
    <span className={`tile-word ${className}`} style={style} role="img" aria-label={word}>
      {word.split('').map((l, i) => <span key={i} className="rtile"><span className="l">{l}</span><span className="v">{LETTER_VALUES[l]}</span></span>)}
    </span>
  );
}

/** The game's name, set in tiles. */
export function Logo({ size = 'clamp(2.3rem, 10.5vw, 5.5rem)' }) {
  return <h1 className="logo" style={{ fontSize: size, lineHeight: 1 }} aria-label="Scrabble"><TileWord word="SCRABBLE" /></h1>;
}
